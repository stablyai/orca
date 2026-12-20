-- ON CONFLICT (uid) reads the row, so without this a runner's synced spend was refused.
CREATE POLICY spend_runner_read ON spend FOR SELECT
  USING (quibo_role() = 'cloud-runner' AND quibo_owns_machine(machine_id));

-- Money spent stays spent: a run may reach central after its claim is gone.
CREATE FUNCTION quibo_runner_claimed(ticket text, machine text) RETURNS boolean
STABLE SECURITY DEFINER LANGUAGE sql AS $$
  SELECT COALESCE(quibo_role() = 'cloud-runner', false) AND quibo_owns_machine(machine) AND EXISTS (
    SELECT 1 FROM events e
    WHERE e.ticket_id = ticket AND e.type = 'claim.claimed' AND e.data->>'machineId' = machine)
$$;

DROP POLICY spend_add ON spend;
CREATE POLICY spend_add ON spend FOR INSERT WITH CHECK (
  quibo_owns_machine(machine_id)
  AND (quibo_writes() OR quibo_runner_ticket(ticket_id)
    OR quibo_runner_claimed(ticket_id, machine_id)));

CREATE POLICY events_runner_spend ON events FOR INSERT WITH CHECK (
  type = 'spend.recorded'
  AND coalesce(author->>'memberId' = quibo_current_member(), false)
  AND quibo_runner_claimed(ticket_id, data->>'machineId'));

-- A runner reads neither budgets nor others' spend, so the hard stop saw nothing to enforce.
CREATE FUNCTION quibo_full_cloud_budgets(ticket text, machine text)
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
  WHERE (quibo_is_database_owner() OR quibo_reads() OR quibo_owns_machine(machine))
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
    'ALTER FUNCTION quibo_runner_claimed(text, text) SET search_path = %I, pg_temp',
    current_schema());
  EXECUTE format(
    'ALTER FUNCTION quibo_full_cloud_budgets(text, text) SET search_path = %I, pg_temp',
    current_schema());
END $$;
