import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Actor, EngineContext, Queryable, RunFailure } from '../contracts'
import type { TriageOptions } from './options'

const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const dispatcherSchema = z.object({ machineId: z.string().optional() })

/** Who may start triage, and what it spent: the cap, the dedupe window and the spend it bills. */
export function createTriageLedger(context: EngineContext, options: TriageOptions) {
  /** The machine triage runs on, and bills: the one this engine starts agents on. */
  const machineId = dispatcherSchema.safeParse(context.config.options.dispatcher).data?.machineId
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

  /** False when the ticket had a triage this window; refused once the budget is spent. */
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
      if (recent.length > 0) {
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
