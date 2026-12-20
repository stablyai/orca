-- Agents and skills an organisation shares. Disabled, never deleted, so every copy hears of it.
CREATE TABLE definitions (
  kind text NOT NULL CHECK (kind IN ('agent', 'skill')),
  name text NOT NULL CHECK (name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND length(name) <= 64),
  content text NOT NULL CHECK (octet_length(content) <= 16384),
  disabled boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (kind, name)
);

-- A local copy only pulls these, so a change made there would be silently lost.
CREATE TRIGGER definitions_central_only BEFORE INSERT OR UPDATE OR DELETE ON definitions
  FOR EACH ROW WHEN (is_local_write()) EXECUTE FUNCTION refuse_local_change();

ALTER TABLE definitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY definitions_read ON definitions FOR SELECT USING (quibo_reads());
CREATE POLICY definitions_manage ON definitions USING (quibo_manages()) WITH CHECK (quibo_manages());

CREATE OR REPLACE FUNCTION quibo_create_login(member text, secret text) RETURNS text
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
    applied_changes, database_identity, sync_state, schema_migrations, goals, milestones,
    milestone_tickets, definitions TO %I', name);
  EXECUTE format('GRANT INSERT ON members, projects, workflows, tickets, messages, events, machines,
    claims, ticket_overrides, approvals, machine_allowances, budgets, spend, doctor_runs,
    applied_changes, goals, milestones, milestone_tickets, definitions TO %I', name);
  EXECUTE format('GRANT UPDATE ON members, projects, workflows, tickets, machines, claims,
    ticket_overrides, approvals, machine_allowances, budgets, doctor_runs, goals, milestones,
    milestone_tickets, definitions TO %I', name);
  EXECUTE format('GRANT DELETE ON projects, workflows, machines, claims, ticket_overrides,
    machine_allowances, budgets, doctor_runs, goals, milestones, milestone_tickets TO %I', name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION quibo_create_login(text, text), quibo_revoke_login(text) TO %I', name);
  INSERT INTO member_logins (login, member_id) VALUES (name, member);
  RETURN name;
END $$;

DO $$
DECLARE
  old text;
BEGIN
  EXECUTE format('ALTER FUNCTION quibo_create_login(text, text) SET search_path = %I, pg_temp', current_schema());
  FOR old IN SELECT l.login FROM member_logins l JOIN pg_roles r ON r.rolname = l.login LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON definitions TO %I', old);
  END LOOP;
END $$;
