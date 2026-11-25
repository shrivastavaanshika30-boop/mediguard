// MediGuard API: serves the app and connects it to your PostgreSQL database.
// Setup: npm install  →  copy .env.example to .env and fill it in  →  npm start  →  open http://localhost:3000
require('dotenv').config();
const path = require('path');
const express = require('express');
const { Pool, types } = require('pg');

// Return values in the shapes the app expects
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));       // NUMERIC → number
types.setTypeParser(1082, (v) => v);                                         // DATE → 'YYYY-MM-DD'
const stamp = (v) => (v === null ? null : v.slice(0, 16).replace(' ', 'T')); // → 'YYYY-MM-DDTHH:MM'
types.setTypeParser(1184, stamp);                                            // TIMESTAMPTZ
types.setTypeParser(1114, stamp);                                            // TIMESTAMP

// One connection pool per database login, so your GRANTs (sql/07_rbac_and_staff.sql) decide what each role may do.
const base = {
  host: process.env.PGHOST || 'localhost',
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || 'mediguard_dev',
  options: `-c TimeZone=${process.env.APP_TIMEZONE || 'Asia/Kolkata'}`, // CURRENT_DATE in your trigger uses this
  max: 5
};
const pools = {
  pharmacist: new Pool({ ...base, user: process.env.PHARMACIST_USER || 'pharmacist_user', password: process.env.PHARMACIST_PASSWORD }),
  auditor: new Pool({ ...base, user: process.env.AUDITOR_USER || 'auditor_user', password: process.env.AUDITOR_PASSWORD }),
  admin: new Pool({ ...base, user: process.env.ADMIN_USER || 'hr_admin_user', password: process.env.ADMIN_PASSWORD })
};
// The app's role switcher sends an X-Role header. Fine for a demo; a real deployment needs proper sign-in.
const dbFor = (req) => pools[req.get('X-Role')] || pools.pharmacist;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const need = (v, label) => { if (v === undefined || v === null || String(v).trim() === '') throw new HttpError(400, `${label} is required`); return typeof v === 'string' ? v.trim() : v; };
const send = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    // 42501 = permission denied · 22xxx bad data · 23xxx constraint · P0001 RAISE EXCEPTION from your trigger/procedure
    const status = e.status || (e.code === '42501' ? 403 : /^(22|23|P0)/.test(e.code || '') ? 409 : 500);
    if (status === 500) console.error(e);
    res.status(status).json({ error: e.message, code: e.code || null, detail: e.detail || null });
  }
};

/* Everything the screens need, in one call */
let lastRefresh = null, lastChanges = [];
app.get('/api/snapshot', send(async (req) => {
  const db = dbFor(req);
  const q = async (sql) => (await db.query(sql)).rows;
  const [[{ today }], suppliers, medicines, inventory_batches, sales_transactions, sale_items] = await Promise.all([
    q("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS today"),
    q('SELECT * FROM suppliers ORDER BY supplier_id'),
    q('SELECT * FROM medicines ORDER BY medicine_id'),
    q('SELECT * FROM inventory_batches ORDER BY batch_id'),
    q('SELECT * FROM sales_transactions ORDER BY sale_id'),
    q('SELECT * FROM sale_items ORDER BY item_id')
  ]);
  let staff_records = [];
  try { staff_records = await q('SELECT * FROM staff_records ORDER BY staff_id'); } catch (e) { /* only mediguard_hr_admin may read staff */ }
  return { today, lastRefresh, lastChanges, suppliers, medicines, inventory_batches, sales_transactions, sale_items, staff_records };
}));

/* Checkout → your ACID FIFO procedure. If it raises, PostgreSQL rolls the whole sale back. */
app.post('/api/sales', send(async (req) => {
  const customer = need(req.body.customer_name, 'Customer name');
  // Match the JSON keys your sp_process_fifo_sale reads from p_items (check sql/05_fifo_procedures.sql)
  const items = (req.body.items || []).map((i) => ({ medicine_id: Number(i.medicine_id), quantity: Number(i.quantity) }));
  const r = await dbFor(req).query('CALL sp_process_fifo_sale($1::varchar, $2::jsonb, NULL, NULL)', [customer, JSON.stringify(items)]);
  return { sale_id: r.rows[0].p_sale_id, total_amount: Number(r.rows[0].p_total_amount) };
}));

/* Receive stock → INSERT; your BEFORE INSERT trigger sets expiry_status and is_locked */
app.post('/api/batches', send(async (req) => {
  const b = req.body;
  const r = await dbFor(req).query(
    `INSERT INTO inventory_batches (medicine_id, supplier_id, batch_code, manufacture_date, expiry_date, quantity_received, current_stock)
     VALUES ($1, $2, upper(trim($3)), $4, $5, $6, $6) RETURNING *`,
    [b.medicine_id, b.supplier_id, need(b.batch_code, 'Batch code'), need(b.manufacture_date, 'Manufacture date'), need(b.expiry_date, 'Expiry date'), b.quantity]);
  return r.rows[0];
}));

/* Lock / unlock (admin only by your GRANTs) */
app.patch('/api/batches/:id/lock', send(async (req) => {
  const want = Boolean(req.body.locked);
  const r = await dbFor(req).query('UPDATE inventory_batches SET is_locked = $1 WHERE batch_id = $2 RETURNING *', [want, Number(req.params.id)]);
  const row = r.rows[0];
  if (!row) throw new HttpError(404, 'Batch not found');
  if (row.is_locked !== want) throw new HttpError(409, `The database kept batch ${row.batch_code} locked: it is ${row.expiry_status === 'EXPIRED' ? 'expired' : 'inside the 30-day window'}.`);
  return row;
}));

/* Expiry refresh: your procedure, plus a before/after diff so the app can say what changed */
async function runRefresh(db) {
  const before = new Map((await db.query('SELECT batch_id, expiry_status FROM inventory_batches')).rows.map((r) => [r.batch_id, r.expiry_status]));
  await db.query('CALL sp_refresh_all_batch_expiry_statuses()');
  const after = (await db.query('SELECT batch_id, expiry_status FROM inventory_batches')).rows;
  lastChanges = after.filter((r) => before.get(r.batch_id) !== r.expiry_status).map((r) => ({ batch_id: r.batch_id, from: before.get(r.batch_id), to: r.expiry_status }));
  lastRefresh = (await db.query(`SELECT to_char(now(), 'YYYY-MM-DD"T"HH24:MI') AS ts`)).rows[0].ts;
  return lastChanges;
}
app.post('/api/refresh', send(async (req) => ({ changes: await runRefresh(dbFor(req)) })));

/* Master data */
app.post('/api/medicines', send(async (req) => {
  const f = req.body;
  return (await dbFor(req).query('INSERT INTO medicines (medicine_name, manufacturer, category, unit_price) VALUES ($1, $2, $3, $4) RETURNING *',
    [need(f.name, 'Medicine name'), need(f.mfr, 'Manufacturer'), need(f.cat, 'Category'), need(f.price, 'Unit price')])).rows[0];
}));
app.post('/api/suppliers', send(async (req) => {
  const f = req.body;
  return (await dbFor(req).query('INSERT INTO suppliers (supplier_name, contact_person, phone, license_number) VALUES ($1, $2, $3, upper(trim($4))) RETURNING *',
    [need(f.name, 'Supplier name'), f.contact || null, f.phone || null, need(f.lic, 'Licence number')])).rows[0];
}));
app.post('/api/staff', send(async (req) => {
  const f = req.body;
  return (await dbFor(req).query('INSERT INTO staff_records (full_name, role_title, department, hire_date) VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE)) RETURNING *',
    [need(f.name, 'Full name'), need(f.title, 'Role title'), need(f.dept, 'Department'), f.hire || null])).rows[0];
}));

/* Nightly job: triggers don't fire as days pass, so run the refresh once per day */
async function nightly() {
  try {
    const d = (await pools.admin.query("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d")).rows[0].d;
    if (!lastRefresh || lastRefresh.slice(0, 10) < d) console.log(`Expiry refresh: ${(await runRefresh(pools.admin)).length} batch(es) changed status`);
  } catch (e) { console.error('Could not reach the database as the admin user. Check .env.\n ', e.message); }
}

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  console.log(`MediGuard running at http://localhost:${PORT}`);
  nightly();
  setInterval(nightly, 30 * 60 * 1000);
});
