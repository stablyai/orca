-- What GitHub said about each ticket's pull request. Null always means unknown.
CREATE TABLE ticket_facts (
  ticket_id text PRIMARY KEY REFERENCES tickets,
  -- The card or issue the ticket came from.
  source_url text,
  branch text,
  pr_number integer CHECK (pr_number > 0),
  pr_url text,
  pr_state text CHECK (pr_state IN ('open', 'draft', 'merged', 'closed')),
  ci_state text CHECK (ci_state IN ('passing', 'failing', 'pending')),
  ci_url text,
  ci_first_passed boolean,
  review_rounds integer CHECK (review_rounds >= 0),
  merged_at timestamptz,
  -- The merged pull request that GitHub's Revert button made for this one.
  reverted_by integer CHECK (reverted_by > 0),
  -- When GitHub last answered; with no pr_number it said there is none.
  checked_at timestamptz
);

-- Whoever may read or change a ticket may read or record its facts.
ALTER TABLE ticket_facts ENABLE ROW LEVEL SECURITY;
CREATE POLICY ticket_facts_read ON ticket_facts FOR SELECT
  USING (quibo_reads() OR quibo_runner_ticket(ticket_id));
CREATE POLICY ticket_facts_add ON ticket_facts FOR INSERT
  WITH CHECK (quibo_writes() OR quibo_runner_ticket(ticket_id));
CREATE POLICY ticket_facts_change ON ticket_facts FOR UPDATE
  USING (quibo_writes() OR quibo_runner_ticket(ticket_id))
  WITH CHECK (quibo_writes() OR quibo_runner_ticket(ticket_id));
GRANT SELECT, INSERT, UPDATE ON ticket_facts TO PUBLIC;

CREATE TRIGGER ticket_facts_capture_insert AFTER INSERT ON ticket_facts
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
-- A read that changed nothing is not worth sending.
CREATE TRIGGER ticket_facts_capture_update AFTER UPDATE ON ticket_facts
  FOR EACH ROW WHEN (is_local_write()
    AND to_jsonb(OLD) - 'checked_at' IS DISTINCT FROM to_jsonb(NEW) - 'checked_at')
  EXECUTE FUNCTION capture_change();
