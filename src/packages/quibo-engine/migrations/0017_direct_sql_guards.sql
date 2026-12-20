-- RLS cannot compare old and new rows, so these hold what member logins may change.
CREATE FUNCTION quibo_guard_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF quibo_current_member() IS NULL THEN
    RETURN NEW;
  END IF;
  -- A runner reads whatever ticket its claim names.
  IF NEW.ticket_id <> OLD.ticket_id THEN
    RAISE EXCEPTION 'a claim stays on its ticket' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- A runner only heartbeats a live lease; the day of slack covers client clock skew.
  IF quibo_role() = 'cloud-runner' AND (
      (NEW.machine_id, NEW.lease_id, NEW.claim_number)
        IS DISTINCT FROM (OLD.machine_id, OLD.lease_id, OLD.claim_number)
      OR OLD.expires_at <= clock_timestamp()
      OR NEW.expires_at > clock_timestamp() + interval '1 day') THEN
    RAISE EXCEPTION 'a runner may only renew its live claim' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claims_guard BEFORE UPDATE ON claims
  FOR EACH ROW EXECUTE FUNCTION quibo_guard_claim();

CREATE FUNCTION quibo_guard_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF quibo_current_member() IS NOT NULL AND (OLD.decision <> 'pending'
      OR (NEW.id, NEW.ticket_id, NEW.step, NEW.requested_at)
        IS DISTINCT FROM (OLD.id, OLD.ticket_id, OLD.step, OLD.requested_at)) THEN
    RAISE EXCEPTION 'only a pending approval can be decided' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER approvals_guard BEFORE UPDATE ON approvals
  FOR EACH ROW EXECUTE FUNCTION quibo_guard_approval();

-- numeric NaN and Infinity pass amount >= 0 and poison every budget sum.
ALTER TABLE spend ADD CONSTRAINT spend_amount_finite CHECK (amount < 'Infinity') NOT VALID;

DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION quibo_guard_claim() SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION quibo_guard_approval() SET search_path = %I, pg_temp', current_schema());
END $$;
