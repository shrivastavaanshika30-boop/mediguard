-- ============================================================================
-- 06: STAFF TABLE AND DATABASE LOGINS FOR THE APP
-- The repo created the three NOLOGIN group roles but no users that can sign in,
-- and no staff_records table. The app's server signs in as these three users.
-- CHANGE THE PASSWORDS, and put the same ones in api/.env
-- ============================================================================

CREATE TABLE IF NOT EXISTS staff_records (
    staff_id    SERIAL PRIMARY KEY,
    full_name   VARCHAR(150) NOT NULL,
    role_title  VARCHAR(80)  NOT NULL,
    department  VARCHAR(50)  NOT NULL CHECK (department IN ('HR', 'ADMIN', 'PHARMACY', 'INVENTORY')),
    hire_date   DATE         NOT NULL DEFAULT CURRENT_DATE,
    is_active   BOOLEAN      NOT NULL DEFAULT TRUE
);

-- Only HR/admin may read or change staff records
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_records TO mediguard_hr_admin;
GRANT USAGE, SELECT, UPDATE ON SEQUENCE staff_records_staff_id_seq TO mediguard_hr_admin;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hr_admin_user') THEN
        CREATE ROLE hr_admin_user LOGIN PASSWORD 'ChangeMe_HRAdmin_2026!';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pharmacist_user') THEN
        CREATE ROLE pharmacist_user LOGIN PASSWORD 'ChangeMe_Pharm_2026!';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'auditor_user') THEN
        CREATE ROLE auditor_user LOGIN PASSWORD 'ChangeMe_Audit_2026!';
    END IF;
END;
$$;

GRANT mediguard_hr_admin   TO hr_admin_user;
GRANT mediguard_pharmacist TO pharmacist_user;
GRANT mediguard_auditor    TO auditor_user;
