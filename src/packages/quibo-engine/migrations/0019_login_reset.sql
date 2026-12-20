-- createLogin used to replace an existing password silently.
CREATE OR REPLACE FUNCTION quibo_create_login(member text, secret text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  name text := 'quibo_' || replace(gen_random_uuid()::text, '-', '');
BEGIN
  PERFORM quibo_require_login_manager(member);
  IF EXISTS (SELECT 1 FROM members WHERE id = member AND removed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'member not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- A row without its role is left by a restore into another cluster, so setup may recreate it.
  DELETE FROM member_logins l WHERE l.member_id = member
    AND NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = l.login);
  -- Replacing a password takes an explicit quibo_revoke_login first; UNIQUE(member_id) covers races.
  IF EXISTS (SELECT 1 FROM member_logins l WHERE l.member_id = member) THEN
    RAISE EXCEPTION 'member already has a login' USING ERRCODE = 'unique_violation';
  END IF;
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
BEGIN
  EXECUTE format('ALTER FUNCTION quibo_create_login(text, text) SET search_path = %I, pg_temp', current_schema());
END $$;
