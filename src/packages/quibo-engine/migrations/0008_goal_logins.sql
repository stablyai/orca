-- Goals follow budgets: every reader sees them, only owners and admins change them.
ALTER TABLE goals ENABLE ROW LEVEL SECURITY;
CREATE POLICY goals_read ON goals FOR SELECT USING (quibo_reads());
CREATE POLICY goals_manage ON goals USING (quibo_manages()) WITH CHECK (quibo_manages());

ALTER TABLE milestones ENABLE ROW LEVEL SECURITY;
CREATE POLICY milestones_read ON milestones FOR SELECT USING (quibo_reads());
CREATE POLICY milestones_manage ON milestones USING (quibo_manages()) WITH CHECK (quibo_manages());

ALTER TABLE milestone_tickets ENABLE ROW LEVEL SECURITY;
CREATE POLICY milestone_tickets_read ON milestone_tickets FOR SELECT USING (quibo_reads());
CREATE POLICY milestone_tickets_manage ON milestone_tickets
  USING (quibo_manages()) WITH CHECK (quibo_manages());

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
    milestone_tickets TO %I', name);
  EXECUTE format('GRANT INSERT ON members, projects, workflows, tickets, messages, events, machines,
    claims, ticket_overrides, approvals, machine_allowances, budgets, spend, doctor_runs,
    applied_changes, goals, milestones, milestone_tickets TO %I', name);
  EXECUTE format('GRANT UPDATE ON members, projects, workflows, tickets, machines, claims,
    ticket_overrides, approvals, machine_allowances, budgets, doctor_runs, goals, milestones,
    milestone_tickets TO %I', name);
  EXECUTE format('GRANT DELETE ON projects, workflows, machines, claims, ticket_overrides,
    machine_allowances, budgets, doctor_runs, goals, milestones, milestone_tickets TO %I', name);
  EXECUTE format('GRANT EXECUTE ON FUNCTION quibo_create_login(text, text), quibo_revoke_login(text) TO %I', name);
  INSERT INTO member_logins (login, member_id) VALUES (name, member);
  RETURN name;
END $$;

-- Replacing the function drops its pinned search_path; logins made before this need the grants.
DO $$
DECLARE
  old text;
BEGIN
  EXECUTE format('ALTER FUNCTION quibo_create_login(text, text) SET search_path = %I, pg_temp',
    current_schema());
  FOR old IN SELECT l.login FROM member_logins l JOIN pg_roles r ON r.rolname = l.login LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON goals, milestones, milestone_tickets TO %I', old);
  END LOOP;
END $$;
