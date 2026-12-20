-- A run that outlived an outage takes back the claim nobody else took, cloud runners included.
-- NULL refuses; 0 renewed; above 0 is the ticket's new version after undoing recovery's requeue.
CREATE FUNCTION quibo_renew_lapsed_claim(ticket text, lease text, number bigint, until timestamptz)
RETURNS integer SECURITY DEFINER LANGUAGE plpgsql AS $$
DECLARE
  t record;
  held record;
  released record;
  machine text;
  restored integer := 0;
BEGIN
  SELECT status, claim_number INTO t FROM tickets WHERE id = ticket FOR NO KEY UPDATE;
  IF t.claim_number IS DISTINCT FROM number THEN RETURN NULL; END IF;
  SELECT machine_id, lease_id, claim_number INTO held FROM claims WHERE ticket_id = ticket FOR UPDATE;
  IF FOUND THEN
    IF held.lease_id <> lease OR held.claim_number <> number THEN RETURN NULL; END IF;
    machine := held.machine_id;
  ELSE
    IF t.status IN ('stopping', 'cancelled', 'done') THEN RETURN NULL; END IF;
    -- Only a release that swept a lapsed lease; a run that let go stays gone.
    SELECT data INTO released FROM events
      WHERE ticket_id = ticket AND type = 'claim.released' AND data->>'claimNumber' = number::text
      ORDER BY sequence DESC LIMIT 1;
    IF NOT FOUND OR released.data->>'lapsed' IS DISTINCT FROM 'true'
      OR released.data->>'leaseId' IS DISTINCT FROM lease THEN RETURN NULL; END IF;
    machine := released.data->>'machineId';
  END IF;
  IF NOT (quibo_is_database_owner() OR COALESCE(quibo_current_member() IS NOT NULL
    AND quibo_role() <> 'viewer' AND quibo_owns_machine(machine), false)) THEN RETURN NULL; END IF;
  -- Replaced, not updated: the claim guard rightly refuses a runner updating a lapsed row.
  DELETE FROM claims WHERE ticket_id = ticket;
  INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
    VALUES (ticket, machine, lease, number, CASE WHEN quibo_role() = 'cloud-runner'
      THEN LEAST(until, clock_timestamp() + interval '1 day') ELSE until END);
  IF held.lease_id IS NULL AND t.status IN ('open', 'waiting') THEN
    UPDATE tickets SET status = 'running', reason = '', version = version + 1, updated_at = now()
      WHERE id = ticket RETURNING version INTO restored;
  END IF;
  RETURN restored;
END $$;

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_renew_lapsed_claim(text, text, bigint, timestamptz) SET search_path = %I, pg_temp', current_schema());
END $$;
