ALTER TABLE doctor_runs DROP CONSTRAINT doctor_runs_state_check;
ALTER TABLE doctor_runs ADD CONSTRAINT doctor_runs_state_check
  CHECK (state IN ('running', 'reported', 'failed', 'refused'));

CREATE INDEX doctor_runs_started_at ON doctor_runs (started_at);
