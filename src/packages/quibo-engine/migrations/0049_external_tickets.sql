-- Tickets that are kept somewhere else first, such as a Notion card, matched by these on every sync.
ALTER TABLE tickets
  ADD COLUMN external_id text UNIQUE,
  ADD COLUMN external_key text UNIQUE,
  -- Who works on it outside Quibo. Null is a normal ticket of Quibo's own.
  ADD COLUMN held_by text,
  ADD COLUMN external jsonb,
  -- Hash of the title and body the sync last wrote, to tell when a person changed them here.
  ADD COLUMN external_text text,
  ADD CONSTRAINT tickets_held_never_runs CHECK (
    held_by IS NULL OR (awaiting_launch AND status IN ('open', 'done', 'cancelled'))
  );

-- 42501, so that a change made offline comes back as a refused one instead of stopping the sync.
CREATE FUNCTION quibo_refuse_held_elsewhere() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'this ticket is worked on outside Quibo' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER tickets_held_elsewhere BEFORE UPDATE ON tickets
  FOR EACH ROW WHEN (OLD.held_by IS NOT NULL
    AND current_setting('quibo.mirroring', true) IS DISTINCT FROM 'on'
    AND current_setting('quibo.applying', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION quibo_refuse_held_elsewhere();

-- In the database too, so an engine that does not know such tickets cannot start on one.
CREATE FUNCTION quibo_refuse_work_elsewhere() RETURNS trigger SECURITY DEFINER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM tickets WHERE id = NEW.ticket_id AND held_by IS NOT NULL) THEN
    RAISE EXCEPTION 'this ticket is worked on outside Quibo' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
-- First by name among the triggers on claims, so its reason is the one people read.
CREATE TRIGGER claims_held_elsewhere BEFORE INSERT ON claims
  FOR EACH ROW WHEN (current_setting('quibo.applying', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION quibo_refuse_work_elsewhere();
CREATE TRIGGER approvals_held_elsewhere BEFORE INSERT OR UPDATE ON approvals
  FOR EACH ROW WHEN (current_setting('quibo.applying', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION quibo_refuse_work_elsewhere();
CREATE TRIGGER machine_allowances_held_elsewhere BEFORE INSERT ON machine_allowances
  FOR EACH ROW WHEN (current_setting('quibo.applying', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION quibo_refuse_work_elsewhere();
CREATE TRIGGER pending_launches_held_elsewhere BEFORE INSERT ON pending_launches
  FOR EACH ROW EXECUTE FUNCTION quibo_refuse_work_elsewhere();

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_refuse_work_elsewhere() SET search_path = %I, pg_temp', current_schema());
END $$;
