-- A removed computer keeps its row: claims, spend and evaluations point at it.
ALTER TABLE machines ADD COLUMN removed_at timestamptz;

-- A function, because a login may only update its own machines, and managers remove others' too.
CREATE FUNCTION quibo_remove_machine(machine text, at timestamptz) RETURNS boolean
SECURITY DEFINER LANGUAGE plpgsql AS $$
DECLARE
  owned_by text;
  owner_role text;
BEGIN
  SELECT m.owner_id, o.role INTO owned_by, owner_role
    FROM machines m JOIN members o ON o.id = m.owner_id
    WHERE m.id = machine AND m.removed_at IS NULL FOR UPDATE OF m;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF NOT COALESCE(quibo_is_database_owner(), false) AND NOT COALESCE(
    (owned_by = quibo_current_member() AND quibo_role() <> 'viewer')
      OR quibo_role() = 'owner' OR (quibo_role() = 'admin' AND owner_role <> 'owner'), false) THEN
    RAISE EXCEPTION 'this login cannot remove that computer' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM claims WHERE machine_id = machine AND expires_at > clock_timestamp()) THEN
    -- The code sync takes as a refusal; any other would be retried for ever and block the outbox.
    RAISE EXCEPTION 'that computer is working on a ticket' USING ERRCODE = 'insufficient_privilege';
  END IF;
  UPDATE machines SET removed_at = at, run_agents = false WHERE id = machine;
  DELETE FROM machine_tokens WHERE machine_id = machine;
  RETURN true;
END $$;

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_remove_machine(text, timestamptz) SET search_path = %I, pg_temp', current_schema());
END $$;
