-- An invite is a login whose password is a one-time code. Until redeemed it is nobody.
ALTER TABLE member_logins ADD invite_hash text, ADD invite_expires_at timestamptz;

CREATE OR REPLACE FUNCTION quibo_current_member() RETURNS text STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT m.id FROM member_logins l JOIN members m ON m.id = l.member_id
  WHERE l.login = session_user AND m.removed_at IS NULL AND l.invite_hash IS NULL
$$;

-- quibo_create_login checks that the caller may manage this member.
CREATE FUNCTION quibo_create_invite(member text, code text, lifetime interval) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  name text := quibo_create_login(member, code);
  expires timestamptz := clock_timestamp() + lifetime;
BEGIN
  UPDATE member_logins SET invite_hash = encode(sha256(convert_to(code, 'UTF8')), 'hex'),
    invite_expires_at = expires WHERE login = name;
  EXECUTE format('ALTER ROLE %I VALID UNTIL %L', name, expires);
  RETURN name;
END $$;

CREATE FUNCTION quibo_invite_pending() RETURNS boolean STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM member_logins WHERE login = session_user AND invite_hash IS NOT NULL)
$$;

-- Acts only on the caller's own login; the row lock makes a second redemption find nothing.
CREATE FUNCTION quibo_redeem_invite(code text, secret text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF secret IS NULL OR secret = code OR length(secret) < 24 THEN
    RAISE EXCEPTION 'choose a new long password' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE member_logins l SET invite_hash = NULL, invite_expires_at = NULL FROM members m
    WHERE m.id = l.member_id AND m.removed_at IS NULL AND l.login = session_user
    AND l.invite_hash = encode(sha256(convert_to(code, 'UTF8')), 'hex')
    AND l.invite_expires_at > clock_timestamp();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite code is wrong, expired or already used'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  EXECUTE format('ALTER ROLE %I PASSWORD %L VALID UNTIL %L', session_user, secret, 'infinity');
END $$;

DO $$
DECLARE
  signature text;
BEGIN
  FOREACH signature IN ARRAY ARRAY['quibo_current_member()', 'quibo_create_invite(text, text, interval)',
    'quibo_invite_pending()', 'quibo_redeem_invite(text, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', signature, current_schema());
  END LOOP;
END $$;
