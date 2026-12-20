-- One database login per person, checked by row-level security. The table owner is not
-- subject to it (never FORCE), so single-owner use needs no extra privilege.
ALTER TABLE members ADD COLUMN removed_at timestamptz;

CREATE TABLE member_logins (
  login text PRIMARY KEY,
  member_id text NOT NULL UNIQUE REFERENCES members,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- session_user, because current_user is the function owner inside SECURITY DEFINER.
CREATE FUNCTION quibo_current_member() RETURNS text STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT m.id FROM member_logins l JOIN members m ON m.id = l.member_id
  WHERE l.login = session_user AND m.removed_at IS NULL
$$;
CREATE FUNCTION quibo_role() RETURNS text STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT role FROM members WHERE id = quibo_current_member()
$$;
CREATE FUNCTION quibo_is_database_owner() RETURNS boolean STABLE LANGUAGE sql AS $$
  SELECT pg_has_role(session_user, relowner, 'USAGE') FROM pg_class WHERE oid = 'members'::regclass
$$;
CREATE FUNCTION quibo_reads() RETURNS boolean STABLE LANGUAGE sql AS $$
  SELECT COALESCE(quibo_role() IN ('owner', 'admin', 'member', 'viewer'), false)
$$;
CREATE FUNCTION quibo_writes() RETURNS boolean STABLE LANGUAGE sql AS $$
  SELECT COALESCE(quibo_role() IN ('owner', 'admin', 'member'), false)
$$;
CREATE FUNCTION quibo_manages() RETURNS boolean STABLE LANGUAGE sql AS $$
  SELECT COALESCE(quibo_role() IN ('owner', 'admin'), false)
$$;
CREATE FUNCTION quibo_owns_machine(machine text) RETURNS boolean STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM machines WHERE id = machine AND owner_id = quibo_current_member())
$$;
-- A cloud runner's tickets are those one of its machines holds a live claim on.
CREATE FUNCTION quibo_runner_ticket(ticket text) RETURNS boolean STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT COALESCE(quibo_role() = 'cloud-runner', false) AND EXISTS (
    SELECT 1 FROM claims c WHERE c.ticket_id = ticket AND c.expires_at > clock_timestamp()
      AND quibo_owns_machine(c.machine_id))
$$;

ALTER TABLE members ENABLE ROW LEVEL SECURITY;
CREATE POLICY members_read ON members FOR SELECT
  USING (quibo_reads() OR id = quibo_current_member());
CREATE POLICY members_add ON members FOR INSERT
  WITH CHECK (quibo_manages() AND (role <> 'owner' OR quibo_role() = 'owner'));
CREATE POLICY members_change ON members FOR UPDATE
  USING (quibo_manages() AND (role <> 'owner' OR quibo_role() = 'owner'))
  WITH CHECK (quibo_manages() AND (role <> 'owner' OR quibo_role() = 'owner'));

ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
CREATE POLICY projects_read ON projects FOR SELECT USING (
  quibo_reads() OR EXISTS (SELECT 1 FROM tickets t WHERE t.project_id = projects.id AND quibo_runner_ticket(t.id)));
CREATE POLICY projects_manage ON projects USING (quibo_manages()) WITH CHECK (quibo_manages());

ALTER TABLE workflows ENABLE ROW LEVEL SECURITY;
CREATE POLICY workflows_read ON workflows FOR SELECT USING (
  quibo_reads() OR EXISTS (SELECT 1 FROM tickets t WHERE t.workflow_name = workflows.name AND quibo_runner_ticket(t.id)));
CREATE POLICY workflows_manage ON workflows USING (quibo_manages()) WITH CHECK (quibo_manages());

ALTER TABLE budgets ENABLE ROW LEVEL SECURITY;
CREATE POLICY budgets_read ON budgets FOR SELECT USING (quibo_reads());
CREATE POLICY budgets_manage ON budgets USING (quibo_manages()) WITH CHECK (quibo_manages());

ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tickets_read ON tickets FOR SELECT USING (quibo_reads() OR quibo_runner_ticket(id));
CREATE POLICY tickets_add ON tickets FOR INSERT WITH CHECK (quibo_writes());
CREATE POLICY tickets_change ON tickets FOR UPDATE
  USING (quibo_writes() OR quibo_runner_ticket(id))
  WITH CHECK (quibo_writes() OR quibo_runner_ticket(id));

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY messages_read ON messages FOR SELECT USING (quibo_reads() OR quibo_runner_ticket(ticket_id));
CREATE POLICY messages_add ON messages FOR INSERT WITH CHECK (
  (quibo_writes() OR quibo_runner_ticket(ticket_id))
  AND (author_id IS NULL OR author_id = quibo_current_member()));

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
CREATE POLICY events_read ON events FOR SELECT USING (quibo_reads() OR quibo_runner_ticket(ticket_id));
CREATE POLICY events_add ON events FOR INSERT WITH CHECK (
  (quibo_writes() OR quibo_runner_ticket(ticket_id))
  AND (author->>'memberId' IS NULL OR author->>'memberId' = quibo_current_member()));

ALTER TABLE machines ENABLE ROW LEVEL SECURITY;
CREATE POLICY machines_read ON machines FOR SELECT
  USING (quibo_reads() OR owner_id = quibo_current_member());
CREATE POLICY machines_add ON machines FOR INSERT WITH CHECK (
  owner_id = quibo_current_member() AND quibo_role() <> 'viewer');
CREATE POLICY machines_change ON machines FOR UPDATE
  USING (owner_id = quibo_current_member() AND quibo_role() <> 'viewer')
  WITH CHECK (owner_id = quibo_current_member() AND quibo_role() <> 'viewer');
CREATE POLICY machines_remove ON machines FOR DELETE USING (quibo_manages());

-- UPDATE stays visible to all writers so SELECT FOR UPDATE sees a held claim; the trigger
-- below is what refuses taking a live one.
ALTER TABLE claims ENABLE ROW LEVEL SECURITY;
CREATE POLICY claims_read ON claims FOR SELECT USING (quibo_reads() OR quibo_owns_machine(machine_id));
CREATE POLICY claims_add ON claims FOR INSERT
  WITH CHECK (quibo_writes() AND quibo_owns_machine(machine_id));
CREATE POLICY claims_change ON claims FOR UPDATE
  USING (quibo_writes() OR quibo_owns_machine(machine_id))
  WITH CHECK (quibo_role() <> 'viewer' AND quibo_owns_machine(machine_id));
CREATE POLICY claims_remove ON claims FOR DELETE USING (
  (quibo_role() <> 'viewer' AND quibo_owns_machine(machine_id))
  OR quibo_manages() OR (quibo_writes() AND expires_at <= clock_timestamp()));

CREATE FUNCTION quibo_keep_live_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF quibo_current_member() IS NOT NULL AND OLD.expires_at > clock_timestamp()
     AND NOT quibo_owns_machine(OLD.machine_id) THEN
    RAISE EXCEPTION 'another machine holds this claim' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claims_keep_live BEFORE UPDATE ON claims
  FOR EACH ROW EXECUTE FUNCTION quibo_keep_live_claim();

ALTER TABLE spend ENABLE ROW LEVEL SECURITY;
CREATE POLICY spend_read ON spend FOR SELECT USING (quibo_reads());
CREATE POLICY spend_add ON spend FOR INSERT WITH CHECK (
  quibo_owns_machine(machine_id) AND (quibo_writes() OR quibo_runner_ticket(ticket_id)));

ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
CREATE POLICY approvals_read ON approvals FOR SELECT USING (quibo_reads());
CREATE POLICY approvals_add ON approvals FOR INSERT
  WITH CHECK (quibo_writes() AND decision = 'pending' AND decided_by IS NULL);
CREATE POLICY approvals_decide ON approvals FOR UPDATE
  USING (quibo_writes()) WITH CHECK (quibo_writes() AND decided_by = quibo_current_member());

ALTER TABLE ticket_overrides ENABLE ROW LEVEL SECURITY;
CREATE POLICY overrides_read ON ticket_overrides FOR SELECT
  USING (quibo_reads() OR quibo_runner_ticket(ticket_id));
CREATE POLICY overrides_write ON ticket_overrides USING (quibo_writes())
  WITH CHECK (quibo_writes() AND (set_by IS NULL OR set_by = quibo_current_member()));

ALTER TABLE machine_allowances ENABLE ROW LEVEL SECURITY;
CREATE POLICY allowances_read ON machine_allowances FOR SELECT USING (quibo_reads());
CREATE POLICY allowances_write ON machine_allowances USING (quibo_writes())
  WITH CHECK (quibo_writes() AND (allowed_by IS NULL OR allowed_by = quibo_current_member()));

ALTER TABLE doctor_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY doctor_read ON doctor_runs FOR SELECT USING (quibo_reads());
CREATE POLICY doctor_write ON doctor_runs USING (quibo_writes()) WITH CHECK (quibo_writes());

ALTER TABLE applied_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY applied_write ON applied_changes USING (quibo_writes()) WITH CHECK (quibo_writes());

-- Member logins insert events but may not touch the counter itself.
ALTER FUNCTION number_event() SECURITY DEFINER;

CREATE FUNCTION quibo_keep_an_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  -- A local copy takes members from the central database, which already checked.
  IF EXISTS (SELECT 1 FROM sync_state) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('quibo.owners'));
  IF NOT EXISTS (SELECT 1 FROM members WHERE role = 'owner' AND removed_at IS NULL) THEN
    RAISE EXCEPTION 'the last owner cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER members_keep_owner AFTER UPDATE ON members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD.role = 'owner') EXECUTE FUNCTION quibo_keep_an_owner();

CREATE FUNCTION quibo_require_login_manager(member text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  target text := (SELECT role FROM members WHERE id = member);
BEGIN
  IF target IS NULL THEN
    RAISE EXCEPTION 'member not found' USING ERRCODE = 'no_data_found';
  END IF;
  IF NOT (quibo_is_database_owner() OR COALESCE(quibo_role() = 'owner', false)
      OR (COALESCE(quibo_role() = 'admin', false) AND target <> 'owner')) THEN
    RAISE EXCEPTION 'not allowed to manage this login' USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

-- Grants go to each login in this database only, so a login has nothing in another org's.
-- Creating logins needs CREATEROLE on the database owner.
CREATE FUNCTION quibo_revoke_login(member text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  old text;
BEGIN
  PERFORM quibo_require_login_manager(member);
  IF member = quibo_current_member() THEN
    RAISE EXCEPTION 'your own login is managed by someone else' USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM member_logins WHERE member_id = member RETURNING login INTO old;
  IF old IS NULL OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = old) THEN
    RETURN;
  END IF;
  EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', current_schema(), old);
  EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', current_schema(), old);
  EXECUTE format('ALTER ROLE %I NOLOGIN', old);
  BEGIN
    EXECUTE format('DROP ROLE %I', old);
  EXCEPTION WHEN dependent_objects_still_exist THEN
    -- An open session's temporary objects; the role stays, unable to log in or read.
    NULL;
  END;
END $$;

CREATE FUNCTION quibo_create_login(member text, secret text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  name text := 'quibo_' || replace(gen_random_uuid()::text, '-', '');
BEGIN
  PERFORM quibo_require_login_manager(member);
  IF EXISTS (SELECT 1 FROM members WHERE id = member AND removed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'member not found' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM quibo_revoke_login(member);
  EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', name, secret);
  EXECUTE format('GRANT SELECT ON members, projects, workflows, tickets, messages, events, machines,
    claims, ticket_overrides, approvals, machine_allowances, budgets, spend, doctor_runs,
    applied_changes, database_identity, sync_state, schema_migrations TO %I', name);
  EXECUTE format('GRANT INSERT ON members, projects, workflows, tickets, messages, events, machines,
    claims, ticket_overrides, approvals, machine_allowances, budgets, spend, doctor_runs,
    applied_changes TO %I', name);
  EXECUTE format('GRANT UPDATE ON members, projects, workflows, tickets, machines, claims,
    ticket_overrides, approvals, machine_allowances, budgets, doctor_runs TO %I', name);
  EXECUTE format('GRANT DELETE ON projects, workflows, machines, claims, ticket_overrides,
    machine_allowances, budgets, doctor_runs TO %I', name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION quibo_create_login(text, text), quibo_revoke_login(text) TO %I', name);
  INSERT INTO member_logins (login, member_id) VALUES (name, member);
  RETURN name;
END $$;

REVOKE EXECUTE ON FUNCTION quibo_create_login(text, text), quibo_revoke_login(text) FROM PUBLIC;

-- pg_temp last, or a temporary table could stand in for member_logins.
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN SELECT oid FROM pg_proc WHERE pronamespace = current_schema()::regnamespace
    AND (proname LIKE 'quibo\_%' OR proname = 'number_event')
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = %I, pg_temp', fn, current_schema());
  END LOOP;
END $$;
