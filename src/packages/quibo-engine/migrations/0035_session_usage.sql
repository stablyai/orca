-- Tokens and cost of each agent session, one row per model. Counts, ids and times only.
CREATE TABLE session_usage (
  uid text PRIMARY KEY,
  -- The same for every row of a session, and the uid of the spend it was counted under.
  session_uid text NOT NULL,
  ticket_id text NOT NULL REFERENCES tickets,
  machine_id text NOT NULL REFERENCES machines,
  claim_number bigint NOT NULL,
  step text NOT NULL,
  runner text NOT NULL,
  agent text NOT NULL,
  agent_session_id text,
  model text,
  input_tokens bigint CHECK (input_tokens >= 0),
  output_tokens bigint CHECK (output_tokens >= 0),
  cache_read_tokens bigint CHECK (cache_read_tokens >= 0),
  cache_write_tokens bigint CHECK (cache_write_tokens >= 0),
  -- US dollars.
  cost_usd numeric CHECK (cost_usd >= 0 AND cost_usd < 'Infinity'),
  -- Why a number above is null.
  unknown text,
  started_at timestamptz,
  ended_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_usage_tokens_together CHECK (
    num_nulls(input_tokens, output_tokens, cache_read_tokens, cache_write_tokens) IN (0, 4)),
  CONSTRAINT session_usage_missing_has_reason CHECK (
    unknown IS NOT NULL OR (input_tokens IS NOT NULL AND cost_usd IS NOT NULL))
);
CREATE INDEX session_usage_by_ticket ON session_usage (ticket_id);

-- Whoever may read or add a run's spend may read or add its usage.
ALTER TABLE session_usage ENABLE ROW LEVEL SECURITY;
CREATE POLICY session_usage_read ON session_usage FOR SELECT USING (quibo_reads());
CREATE POLICY session_usage_runner_read ON session_usage FOR SELECT
  USING (quibo_role() = 'cloud-runner' AND quibo_owns_machine(machine_id));
CREATE POLICY session_usage_add ON session_usage FOR INSERT WITH CHECK (
  quibo_owns_machine(machine_id)
  AND (quibo_writes() OR quibo_runner_ticket(ticket_id)
    OR quibo_runner_claimed(ticket_id, machine_id)));

-- RLS limits the rows; granting to PUBLIC leaves quibo_create_login as it is.
GRANT SELECT, INSERT ON session_usage TO PUBLIC;

CREATE POLICY events_runner_usage ON events FOR INSERT WITH CHECK (
  type = 'usage.recorded'
  AND coalesce(author->>'memberId' = quibo_current_member(), false)
  AND quibo_runner_claimed(ticket_id, data->>'machineId'));

CREATE TRIGGER session_usage_capture AFTER INSERT ON session_usage
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION capture_change();
