-- Who may decide, kept with the request so a later workflow edit cannot weaken it. Null is any
-- member, as before.
ALTER TABLE approvals ADD COLUMN approver text CHECK (approver = 'owner');
-- The claim whose run asked, which tells this run's approval from an earlier run's.
ALTER TABLE approvals ADD COLUMN claim_number integer;

-- A pending request may be taken over by the ticket's next run; deciding is still signed.
DROP POLICY approvals_decide ON approvals;
CREATE POLICY approvals_decide ON approvals FOR UPDATE
  USING (quibo_writes()) WITH CHECK (quibo_writes() AND (decided_by = quibo_current_member()
    OR (decision = 'pending' AND decided_by IS NULL)));

CREATE OR REPLACE FUNCTION quibo_guard_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF quibo_current_member() IS NULL THEN
    RETURN NEW;
  END IF;
  IF OLD.decision <> 'pending'
      OR (NEW.id, NEW.ticket_id, NEW.step, NEW.requested_at)
        IS DISTINCT FROM (OLD.id, OLD.ticket_id, OLD.step, OLD.requested_at) THEN
    RAISE EXCEPTION 'only a pending approval can be decided' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.approver IS NOT NULL AND NEW.approver IS DISTINCT FROM OLD.approver THEN
    RAISE EXCEPTION 'an approval keeps its approver' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.decision <> 'pending' AND NEW.approver = 'owner'
      AND quibo_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'only the owner can decide this approval' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_guard_approval() SET search_path = %I, pg_temp', current_schema());
END $$;
