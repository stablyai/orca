-- Only a person approves: a runner could file a decision on the ticket it was working on.
CREATE POLICY events_approval_writer ON events AS RESTRICTIVE FOR INSERT
  WITH CHECK (type <> 'approval.decided' OR quibo_writes());

-- A runner could probe the budgets and spend of any ticket by naming its own machine.
CREATE OR REPLACE FUNCTION quibo_full_cloud_budgets(ticket text, machine text)
RETURNS TABLE (scope_kind text, spent numeric, limit_amount numeric)
STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT b.scope_kind::text, total.spent, b.limit_amount
  FROM budgets b CROSS JOIN LATERAL (
    SELECT coalesce(sum(s.amount), 0) AS spent
    FROM spend s JOIN tickets t ON t.id = s.ticket_id
    WHERE b.scope_kind = 'global'
      OR (b.scope_kind = 'ticket' AND s.ticket_id = b.scope_id)
      OR (b.scope_kind = 'machine' AND s.machine_id = b.scope_id)
      OR (b.scope_kind = 'project' AND t.project_id = b.scope_id)
  ) total
  JOIN machines m ON m.id = machine AND m.kind = 'cloud'
  WHERE (quibo_is_database_owner() OR quibo_reads() OR (quibo_owns_machine(machine)
      AND (quibo_runner_ticket(ticket) OR quibo_runner_claimed(ticket, machine))))
    AND total.spent >= b.limit_amount
    AND (b.scope_kind = 'global'
      OR (b.scope_kind = 'ticket' AND b.scope_id = ticket)
      OR (b.scope_kind = 'machine' AND b.scope_id = machine)
      OR (b.scope_kind = 'project'
        AND b.scope_id = (SELECT project_id FROM tickets WHERE id = ticket)))
  ORDER BY array_position(ARRAY['ticket','machine','project','global'], b.scope_kind::text)
$$;

DO $$ BEGIN
  EXECUTE format(
    'ALTER FUNCTION quibo_full_cloud_budgets(text, text) SET search_path = %I, pg_temp',
    current_schema());
END $$;
