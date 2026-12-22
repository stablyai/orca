import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Actor, EngineContext, Queryable, RunFailure } from '../contracts'
import type { TriageOptions } from './options'

const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const dispatcherSchema = z.object({ machineId: z.string().optional() })

/** Who may start triage, and what it spent: the cap, the dedupe window and the spend it bills. */
export function createTriageLedger(context: EngineContext, options: TriageOptions) {
  /** The machine triage runs on, and bills. Read late: the service only knows it after creating the engine. */
  const machineId = () =>
    dispatcherSchema.safeParse(context.config.options.dispatcher).data?.machineId
  /** Spend uids of the triage this process started; any other open one of this machine is dead. */
  const mine = new Set<string>()

  /** Closes triage this machine left open when its engine stopped: it can never report its cost. */
  async function closeAbandoned(tx: Queryable, machine: string): Promise<void> {
    const abandoned = await tx.query<{ ticket_id: string; uid: string; spent: number }>(
      `SELECT s.ticket_id, s.data->>'spendUid' AS uid, coalesce((
         SELECT sum(p.amount) FROM spend p WHERE p.uid = s.data->>'spendUid'), 0)::float8 AS spent
       FROM events s WHERE s.type = 'triage.started' AND s.data->>'machineId' = $1
       AND NOT (s.data->>'spendUid' = ANY($2::text[])) AND NOT EXISTS (
         SELECT 1 FROM events e WHERE e.ticket_id = s.ticket_id
         AND e.type IN ('triage.finished', 'triage.failed') AND e.sequence > s.sequence)`,
      [machine, [...mine]]
    )
    for (const row of abandoned) {
      await context.events.append(tx, {
        ticketId: row.ticket_id,
        author: ENGINE,
        type: 'triage.failed',
        data: {
          error: 'The engine stopped before this triage finished',
          cost: row.spent,
          at: context.clock.now().toISOString()
        }
      })
    }
  }

  /** True when this run is triage's own requeue: nobody else moved the ticket since. */
  async function isOwnRetry(tx: Queryable, ticketId: string): Promise<boolean> {
    const rows = await tx.query(
      `SELECT 1 FROM events f WHERE f.ticket_id = $1 AND f.type = 'triage.finished'
       AND f.data->>'action' <> 'diagnose' AND NOT EXISTS (
         SELECT 1 FROM events e WHERE e.ticket_id = f.ticket_id AND e.sequence > f.sequence
         AND (e.type LIKE 'triage.%' OR (e.type = 'ticket.updated' AND (
           e.data->'changes'->>'status' = 'done'
           OR (e.author->>'kind' <> 'engine' AND e.data->'changes'->>'status' IS NOT NULL)))))
       LIMIT 1`,
      [ticketId]
    )
    return rows.length > 0
  }

  /** Deduped after a triage this window or its failed requeue; refused once the budget is spent. */
  async function claim(
    failure: RunFailure,
    machine: string
  ): Promise<
    { kind: 'claimed'; uid: string } | { kind: 'deduped' } | { kind: 'refused'; reason: string }
  > {
    const now = context.clock.now()
    const since = new Date(now.getTime() - options.perTicketMinutes * 60_000)
    const budgetSince = new Date(now.getTime() - options.budgetWindowHours * 3_600_000)
    return context.db.transaction(async (tx) => {
      // Why: the budget spans tickets, so counting and recording must not interleave.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('quibo-engine:triage'))`)
      const recent = await tx.query(
        `SELECT 1 FROM events WHERE ticket_id = $1 AND type = 'triage.started'
         AND (data->>'at')::timestamptz > $2 LIMIT 1`,
        [failure.ticketId, since]
      )
      // A run may outlast the window, so its age alone would let one ticket loop for ever.
      if (recent.length > 0 || (await isOwnRetry(tx, failure.ticketId))) {
        return { kind: 'deduped' }
      }
      await closeAbandoned(tx, machine)
      // Counted from the spend table, so a triage whose engine died adds only what it recorded.
      const [spent] = await tx.query<{ total: number }>(
        `SELECT coalesce(sum(p.amount), 0)::float8 AS total FROM events s
         JOIN spend p ON p.uid = s.data->>'spendUid'
         WHERE s.type = 'triage.started' AND (s.data->>'at')::timestamptz > $1`,
        [budgetSince]
      )
      // A triage still at work has not reported its cost: count it at the most it may spend.
      const [open] = await tx.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM events s WHERE s.type = 'triage.started'
         AND (s.data->>'at')::timestamptz > $1 AND NOT EXISTS (
           SELECT 1 FROM events e WHERE e.ticket_id = s.ticket_id
           AND e.type IN ('triage.finished', 'triage.failed') AND e.sequence > s.sequence)`,
        [budgetSince]
      )
      const committed = spent.total + open.count * options.maxCostPerRun
      if (committed + options.maxCostPerRun > options.maxCost) {
        return {
          kind: 'refused',
          reason: `The triage budget is used up: ${spent.total} of ${options.maxCost} spent in ${options.budgetWindowHours}h`
        }
      }
      const uid = randomUUID()
      const { session: _session, ...facts } = failure
      await context.events.append(tx, {
        ticketId: failure.ticketId,
        author: ENGINE,
        type: 'triage.started',
        data: { ...facts, machineId: machine, spendUid: uid, at: now.toISOString() }
      })
      mine.add(uid)
      return { kind: 'claimed', uid }
    })
  }

  /** Through the normal spend path, so ticket, project and machine budgets count it. */
  async function bill(ticketId: string, machine: string, uid: string, cost: number) {
    if (cost > 0) {
      await context.budget.record(
        { ...ENGINE, machineId: machine },
        {
          ticketId,
          machineId: machine,
          amount: cost,
          uid
        }
      )
    }
  }

  return { machineId, claim, bill }
}
