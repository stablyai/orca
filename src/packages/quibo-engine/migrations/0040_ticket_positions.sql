-- Where a ticket is in a workflow that has step kinds. Other tickets have no row.
CREATE TABLE ticket_positions (
  ticket_id text PRIMARY KEY REFERENCES tickets,
  workflow text NOT NULL,
  -- Null once every step is finished.
  step text,
  step_index integer NOT NULL CHECK (step_index >= 0),
  -- The step was a person's when the ticket got there, so a later workflow edit cannot skip it.
  person_step boolean NOT NULL,
  -- Goes up when steps run again; approvals and agent sessions of an earlier round do not count.
  round integer NOT NULL CHECK (round > 0),
  returns integer NOT NULL CHECK (returns >= 0),
  -- What the next agent is told: {from: 'person' | 'report', step, text}.
  note jsonb,
  -- How many times a person had put the ticket back when this was written.
  reopens integer NOT NULL CHECK (reopens >= 0),
  -- The claim that wrote it and its write number: the higher pair is the newer position.
  claim_number integer NOT NULL,
  revision integer NOT NULL,
  machine_id text NOT NULL REFERENCES machines
);

-- Whoever may read or change a ticket may do the same here, writing only as their own machine.
ALTER TABLE ticket_positions ENABLE ROW LEVEL SECURITY;
CREATE POLICY ticket_positions_read ON ticket_positions FOR SELECT
  USING (quibo_reads() OR quibo_runner_ticket(ticket_id));
CREATE POLICY ticket_positions_add ON ticket_positions FOR INSERT
  WITH CHECK ((quibo_writes() OR quibo_runner_ticket(ticket_id)) AND quibo_owns_machine(machine_id));
CREATE POLICY ticket_positions_change ON ticket_positions FOR UPDATE
  USING (quibo_writes() OR quibo_runner_ticket(ticket_id))
  WITH CHECK ((quibo_writes() OR quibo_runner_ticket(ticket_id)) AND quibo_owns_machine(machine_id));
GRANT SELECT, INSERT, UPDATE ON ticket_positions TO PUBLIC;

CREATE TRIGGER ticket_positions_capture_insert AFTER INSERT ON ticket_positions
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
CREATE TRIGGER ticket_positions_capture_update AFTER UPDATE ON ticket_positions
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();

-- What the person said when rejecting.
ALTER TABLE approvals ADD COLUMN note text;
-- The round that asked; null outside workflows with step kinds.
ALTER TABLE approvals ADD COLUMN round integer;
