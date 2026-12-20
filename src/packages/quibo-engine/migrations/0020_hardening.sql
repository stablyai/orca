-- A member's unsigned message is signed as that member; only the database owner leaves it unsigned.
CREATE FUNCTION quibo_sign_message() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.author_id := coalesce(NEW.author_id, quibo_current_member());
  RETURN NEW;
END $$;
CREATE TRIGGER messages_signed BEFORE INSERT ON messages
  FOR EACH ROW EXECUTE FUNCTION quibo_sign_message();

DROP POLICY messages_add ON messages;
CREATE POLICY messages_add ON messages FOR INSERT
  WITH CHECK (
    (quibo_writes() OR quibo_runner_ticket(ticket_id))
    AND coalesce(author_id = quibo_current_member(), false)
  );

-- Only member logins get CONNECT back. A trigger, so the login functions stay as they are.
CREATE FUNCTION quibo_login_connect() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  name text := CASE TG_OP WHEN 'DELETE' THEN OLD.login ELSE NEW.login END;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = name) THEN
    EXECUTE format(
      CASE TG_OP WHEN 'DELETE' THEN 'REVOKE CONNECT ON DATABASE %I FROM %I'
        ELSE 'GRANT CONNECT ON DATABASE %I TO %I' END,
      current_database(), name);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER member_logins_connect AFTER INSERT OR DELETE ON member_logins
  FOR EACH ROW EXECUTE FUNCTION quibo_login_connect();

DO $$
DECLARE
  old record;
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY['quibo_sign_message', 'quibo_login_connect'] LOOP
    EXECUTE format('ALTER FUNCTION %I() SET search_path = %I, pg_temp', fn, current_schema());
  END LOOP;
  -- A role that does not own the database only gets a warning here, and nothing changes.
  EXECUTE format('REVOKE CONNECT, TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  FOR old IN SELECT l.login FROM member_logins l JOIN pg_roles r ON r.rolname = l.login LOOP
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), old.login);
  END LOOP;
END $$;
