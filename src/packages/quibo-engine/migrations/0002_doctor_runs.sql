CREATE TABLE doctor_runs (
  ticket_id text NOT NULL REFERENCES tickets,
  case_key text NOT NULL,
  state text NOT NULL CHECK (state IN ('running', 'reported', 'failed')),
  started_at timestamptz NOT NULL,
  PRIMARY KEY (ticket_id, case_key)
);

CREATE UNIQUE INDEX doctor_runs_one_running ON doctor_runs (ticket_id) WHERE state = 'running';
