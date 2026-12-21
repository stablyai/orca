-- A machine outrun while offline flags the ticket for a person, even once the lost claim hides it.
-- False, writing nothing, unless the caller owns `machine` and another machine claimed since `lost`.
CREATE FUNCTION quibo_flag_outrun(
  ticket text, event_id text, author jsonb, machine text, lost bigint, rejected text,
  reason text, keeps text[]
) RETURNS boolean SECURITY DEFINER LANGUAGE plpgsql AS $$
DECLARE
  t record;
BEGIN
  IF NOT (quibo_is_database_owner() OR COALESCE(quibo_current_member() IS NOT NULL
    AND quibo_role() <> 'viewer' AND quibo_owns_machine(machine)
    AND author->>'memberId' = quibo_current_member(), false)) THEN
    RETURN false;
  END IF;
  SELECT status, claim_number INTO t FROM tickets WHERE id = ticket FOR NO KEY UPDATE;
  IF NOT FOUND OR t.claim_number <= lost THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM events WHERE ticket_id = ticket AND type = 'claim.claimed'
      AND data->>'machineId' = machine AND data->>'claimNumber' = lost::text)
    OR NOT EXISTS (SELECT 1 FROM events WHERE ticket_id = ticket AND type = 'claim.claimed'
      AND (data->>'claimNumber')::bigint > lost AND data->>'machineId' <> machine) THEN
    RETURN false;
  END IF;
  INSERT INTO events (id, ticket_id, author, type, data)
    SELECT event_id, ticket, author, 'ticket.conflict', jsonb_build_object(
      'field', 'status', 'kept', t.status, 'rejected', rejected, 'claimLost', true,
      'claimNumber', t.claim_number, 'lostClaimNumber', lost)
    WHERE NOT EXISTS (SELECT 1 FROM events WHERE id = event_id);
  IF NOT (t.status = ANY (keeps)) THEN
    UPDATE tickets SET status = 'needs-owner', reason = quibo_flag_outrun.reason,
      version = version + 1, updated_at = now() WHERE id = ticket;
  END IF;
  RETURN true;
END $$;

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_flag_outrun(text, text, jsonb, text, bigint, text, text, text[]) SET search_path = %I, pg_temp', current_schema());
END $$;
