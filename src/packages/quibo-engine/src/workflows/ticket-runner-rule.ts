import type { Id, Machine, Queryable, RunnerRule } from '../contracts'
import { DEFAULT_RULE, ruleRefusal } from './rules'

/** The stored rule and allowance for one ticket, judged against the machine claiming it. */
export async function runnerRuleRefusal(
  db: Queryable,
  ticketId: Id,
  machine: Pick<Machine, 'id' | 'kind'>
): Promise<string | null> {
  const [row] = await db.query<{ rule: RunnerRule | null; allowed: boolean }>(
    `SELECT coalesce(o.runner, w.runner) AS rule, EXISTS (
       SELECT 1 FROM machine_allowances a
       WHERE a.ticket_id = t.id AND a.machine_id = $2 AND a.used_at IS NULL) AS allowed
     FROM tickets t
     LEFT JOIN ticket_overrides o ON o.ticket_id = t.id
     LEFT JOIN workflows w ON w.name = t.workflow_name
     WHERE t.id = $1`,
    [ticketId, machine.id]
  )
  return ruleRefusal(row?.rule ?? DEFAULT_RULE, row?.allowed ? machine.id : null, machine)
}
