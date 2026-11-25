# Run MediGuard with the real database

The app talks to PostgreSQL through a small Node.js server in `api/`. A browser can't log in to PostgreSQL directly, so the server sits in the middle: the page asks the server, and the server runs your SQL (`sp_process_fifo_sale`, the expiry trigger and the reports).

```
browser (api/public/index.html)  →  api/server.js  →  PostgreSQL (mediguard_dev)
```

## 1. Install two things (once)

- PostgreSQL 14 or newer (you already have it if you ran the SQL files)
- Node.js 18 or newer, from nodejs.org

## 2. Build the database

From this folder:

```
createdb -U postgres mediguard_dev
psql -U postgres -d mediguard_dev -v ON_ERROR_STOP=1 -f build_all.sql
```

This creates the tables, trigger, procedures, roles and three login users, and loads a sample pharmacy (`07_demo_data.sql`). Leave that last line out of `build_all.sql` if you want empty tables.

Optional, to run the team's test cases (it empties the tables, so use a separate database):

```
createdb -U postgres mediguard_test
psql -U postgres -d mediguard_test -v ON_ERROR_STOP=1 -f 01_master_tables.sql -f 03_expiry_triggers.sql -f 04_sales_tables.sql -f 06_staff_and_logins.sql -f 05_qa_and_verification.sql
```

You should see TC-01 to TC-06 PASSED.

## 3. Start the server

```
cd api
npm install
cp .env.example .env        (Windows: copy .env.example .env)
npm start
```

Edit `.env` if your database name, port or passwords differ. The three passwords must match the ones in `06_staff_and_logins.sql`.

## 4. Open the app

Go to http://localhost:3000. The strip at the top says **Live · Connected to PostgreSQL**. If it says Demo, the page could not reach the server: check the terminal running `npm start`.

## Try these

- Sell 35 Amoxicillin 500mg: the receipt shows the two batches it came from.
- Open the app in two tabs, add the same medicine in both, and save in both. The second sale rolls back and nothing is charged.
- Switch to Store admin and try to unlock a batch with 30 days left: the trigger refuses.
- Switch to Auditor: billing, receiving and staff records are blocked by the database grants.

Check any of it in psql, e.g. `SELECT * FROM sales_transactions ORDER BY sale_id DESC LIMIT 5;`

## Notes

- Never commit `api/.env` (it holds passwords). `api/.gitignore` already excludes it.
- The role switcher sends the role in a header. That is fine for a demo; a real deployment needs proper sign-in.
- The server runs the expiry refresh once a day while it is running, because a trigger cannot fire just because a day has passed.
