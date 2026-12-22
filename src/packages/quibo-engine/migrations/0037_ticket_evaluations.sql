-- What an agent said about how well a done ticket's merged change follows its text. One row per
-- finished evaluation; the newest counts. The score is computed from `requirements` when read.
CREATE TABLE ticket_evaluations (
  -- Also the uid of the spend it was billed under.
  uid text PRIMARY KEY,
  ticket_id text NOT NULL REFERENCES tickets,
  machine_id text NOT NULL REFERENCES machines,
  pr_number integer NOT NULL CHECK (pr_number > 0),
  commit_sha text NOT NULL CHECK (commit_sha ~ '^[0-9a-f]{40,64}$'),
  -- Null when the agent did not say.
  model text,
  -- US dollars; null when the agent did not say.
  cost_usd numeric CHECK (cost_usd >= 0 AND cost_usd < 'Infinity'),
  requirements jsonb NOT NULL CHECK (jsonb_typeof(requirements) = 'array'),
  summary text NOT NULL,
  -- The ticket or the diff was too long, so the agent saw only a part.
  partial boolean NOT NULL,
  evaluated_at timestamptz NOT NULL
);
CREATE INDEX ticket_evaluations_by_ticket ON ticket_evaluations (ticket_id, evaluated_at DESC);

-- Whoever reads tickets reads it. A person who may change them adds it, for their own machine. A
-- cloud runner does neither: it holds no claim on a done ticket.
ALTER TABLE ticket_evaluations ENABLE ROW LEVEL SECURITY;
CREATE POLICY ticket_evaluations_read ON ticket_evaluations FOR SELECT USING (quibo_reads());
CREATE POLICY ticket_evaluations_add ON ticket_evaluations FOR INSERT
  WITH CHECK (quibo_writes() AND quibo_owns_machine(machine_id));
GRANT SELECT, INSERT ON ticket_evaluations TO PUBLIC;

CREATE TRIGGER ticket_evaluations_capture AFTER INSERT ON ticket_evaluations
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
