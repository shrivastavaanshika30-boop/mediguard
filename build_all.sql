-- Builds the whole MediGuard database in the right order.
-- Run from this folder on an empty database:
--   psql -U postgres -d mediguard_dev -v ON_ERROR_STOP=1 -f build_all.sql
\i 01_master_tables.sql
\i 03_expiry_triggers.sql
\i 04_sales_tables.sql
\i 04_reports_indexes_and_explain.sql
\i 06_staff_and_logins.sql
\i 07_demo_data.sql

-- Test cases live in 05_qa_and_verification.sql. It empties the tables, so run it on a
-- separate test database (for example mediguard_test), not the one the app uses.
