-- A cloud runner could push nothing: it may not mark its change as applied.
CREATE POLICY applied_runner_read ON applied_changes FOR SELECT
  USING (quibo_role() = 'cloud-runner');
CREATE POLICY applied_runner_add ON applied_changes FOR INSERT
  WITH CHECK (quibo_role() = 'cloud-runner');

-- A lost claim hides the ticket, so the refusal can only be recorded without one.
CREATE POLICY events_runner_refused ON events FOR INSERT WITH CHECK (
  quibo_role() = 'cloud-runner' AND type LIKE '%.conflict' AND ticket_id IS NULL
  AND coalesce(author->>'memberId' = quibo_current_member(), false));

-- Moving its ticket to another workflow or project would change its rules and what it can read.
CREATE FUNCTION quibo_guard_runner_ticket() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  work text[] := ARRAY['title', 'body', 'status', 'priority', 'reason', 'version', 'updated_at'];
BEGIN
  IF quibo_role() = 'cloud-runner' AND (to_jsonb(NEW) - work) IS DISTINCT FROM (to_jsonb(OLD) - work) THEN
    RAISE EXCEPTION 'a runner may only work on its ticket' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tickets_runner_guard BEFORE UPDATE ON tickets
  FOR EACH ROW EXECUTE FUNCTION quibo_guard_runner_ticket();

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION quibo_guard_runner_ticket() SET search_path = %I, pg_temp', current_schema());
END $$;
