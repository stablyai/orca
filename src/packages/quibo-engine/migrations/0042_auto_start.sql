-- Whether agents start on new tickets from Tasks by themselves. No row means they wait for Launch.
CREATE TABLE auto_start_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL
);

-- A local copy only pulls this, so a change made there would be silently lost.
CREATE TRIGGER auto_start_settings_central_only BEFORE INSERT OR UPDATE OR DELETE ON auto_start_settings
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION refuse_local_change();

ALTER TABLE auto_start_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY auto_start_settings_read ON auto_start_settings FOR SELECT USING (quibo_reads());
CREATE POLICY auto_start_settings_manage ON auto_start_settings
  USING (quibo_manages()) WITH CHECK (quibo_manages());

-- RLS limits the rows; granting to PUBLIC reaches the logins that exist and those to come.
GRANT SELECT, INSERT, UPDATE ON auto_start_settings TO PUBLIC;

-- Held until someone presses Launch. Every ticket that exists keeps starting as before.
ALTER TABLE tickets ADD COLUMN awaiting_launch boolean NOT NULL DEFAULT false;

-- Launch lifts the hold for good, whatever writes the ticket later. A sync copies central's word.
CREATE FUNCTION quibo_keep_launch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.awaiting_launch := false;
  RETURN NEW;
END $$;
CREATE TRIGGER tickets_keep_launch BEFORE UPDATE ON tickets
  FOR EACH ROW WHEN (NEW.awaiting_launch AND NOT OLD.awaiting_launch
    AND current_setting('quibo.applying', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION quibo_keep_launch();

-- In the database too, so an engine that does not know the hold cannot claim past it. A copy of a
-- claim that central granted may arrive before the lifted hold does.
CREATE FUNCTION quibo_refuse_held_ticket() RETURNS trigger SECURITY DEFINER LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM tickets WHERE id = NEW.ticket_id AND awaiting_launch) THEN
    RAISE EXCEPTION 'this ticket is waiting for Launch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claims_refuse_held BEFORE INSERT ON claims
  FOR EACH ROW WHEN (current_setting('quibo.applying', true) IS DISTINCT FROM 'on')
  EXECUTE FUNCTION quibo_refuse_held_ticket();

DO $$ BEGIN
  EXECUTE format('ALTER FUNCTION quibo_keep_launch() SET search_path = %I, pg_temp', current_schema());
  EXECUTE format('ALTER FUNCTION quibo_refuse_held_ticket() SET search_path = %I, pg_temp', current_schema());
END $$;
