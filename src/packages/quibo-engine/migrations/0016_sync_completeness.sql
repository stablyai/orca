-- Approvals, machine allowances, budgets, spend, machines and doctor runs join the sync.
-- machine_tokens never does: secrets stay where they were made.

-- spend.id is numbered per database, so a row needs its own identity to be sent once.
ALTER TABLE spend ADD COLUMN uid text NOT NULL DEFAULT gen_random_uuid()::text UNIQUE;

CREATE TRIGGER machines_capture AFTER INSERT OR UPDATE ON machines
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
CREATE TRIGGER approvals_capture AFTER INSERT OR UPDATE ON approvals
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
CREATE TRIGGER machine_allowances_capture AFTER INSERT OR UPDATE ON machine_allowances
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
CREATE TRIGGER budgets_capture AFTER INSERT OR UPDATE ON budgets
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
CREATE TRIGGER spend_capture AFTER INSERT ON spend
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
CREATE TRIGGER doctor_runs_capture AFTER INSERT OR UPDATE ON doctor_runs
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();

-- A database linked before this migration still holds rows central never saw. Machines go
-- first: the others point at them.
INSERT INTO outbox (change_id, table_name, new_row)
SELECT gen_random_uuid()::text, table_name, new_row
FROM (
  SELECT 1 AS step, 'machines' AS table_name, to_jsonb(t) AS new_row FROM machines t
  UNION ALL SELECT 2, 'approvals', to_jsonb(t) FROM approvals t
  UNION ALL SELECT 3, 'machine_allowances', to_jsonb(t) FROM machine_allowances t
  UNION ALL SELECT 4, 'budgets', to_jsonb(t) FROM budgets t
  UNION ALL SELECT 5, 'spend', to_jsonb(t) FROM spend t
  UNION ALL SELECT 6, 'doctor_runs', to_jsonb(t) FROM doctor_runs t
) existing
WHERE EXISTS (SELECT 1 FROM sync_state)
ORDER BY step;

-- Fetch again from the start, for the rows central already had.
UPDATE sync_state SET position = 0;
