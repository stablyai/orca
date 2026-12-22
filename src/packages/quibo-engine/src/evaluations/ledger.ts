import { randomUUID } from 'node:crypto'
import { cloudBudgetRefusal } from '../budget'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type EvaluationRun,
  type Id,
  type Queryable
} from '../contracts'
import type { EvaluationOptions } from './options'
import { lastRun } from './stored'

/** Past the agent's own time limit, for reading GitHub and storing the answer. */
const DEADLINE_MARGIN_MS = 5 * 60_000

type Claimed = { uid: string | null; run: EvaluationRun }

/** Who may start an evaluation, and what they spent. */
export function createEvaluationLedger(context: EngineContext, options: EvaluationOptions) {
  /** Spent in the window. A run that never said what it cost counts at the most it could spend. */
  async function committed(tx: Queryable, now: Date): Promise<number> {
    const [row] = await tx.query<{ total: number }>(
      `SELECT coalesce(sum(coalesce(
         (e.data->>'cost')::numeric, (s.data->>'maxCost')::numeric)), 0)::float8 AS total
       FROM events s LEFT JOIN events e ON e.ticket_id = s.ticket_id
         AND e.type IN ('evaluation.finished', 'evaluation.failed')
         AND e.data->>'uid' = s.data->>'uid'
       WHERE s.type = 'evaluation.started' AND (s.data->>'at')::timestamptz > $1`,
      [new Date(now.getTime() - options.budgetWindowHours * 3_600_000)]
    )
    return row.total
  }

  async function overBudget(
    tx: Queryable,
    ticketId: Id,
    machineId: Id,
    now: Date
  ): Promise<string | null> {
    // The same hard stop as a run: a cloud machine does not spend past a full budget.
    const refusal = await cloudBudgetRefusal(tx, ticketId, machineId)
    if (refusal) {
      return refusal
    }
    const { maxCost, maxCostPerRun, budgetWindowHours } = options
    const spent = await committed(tx, now)
    return spent + maxCostPerRun > maxCost
      ? `The evaluation budget is used up: $${spent.toFixed(2)} of $${maxCost.toFixed(2)} spent or reserved in ${budgetWindowHours}h, and one evaluation may cost $${maxCostPerRun.toFixed(2)}`
      : null
  }

  /** Reserves the cost of one run. Its `uid` is null when the budget refused it. */
  async function claim(author: Actor, ticketId: Id, machineId: Id): Promise<Claimed> {
    const now = context.clock.now()
    const at = now.toISOString()
    return context.db.transaction(async (tx): Promise<Claimed> => {
      // Why: the budget spans tickets, so counting and recording must not interleave.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('quibo-engine:evaluation'))`)
      if ((await lastRun(tx, ticketId, now))?.status === 'running') {
        throw new EngineError('invalid', 'This ticket is already being evaluated')
      }
      const reason = await overBudget(tx, ticketId, machineId, now)
      if (reason) {
        await context.events.append(tx, {
          ticketId,
          author,
          type: 'evaluation.refused',
          data: { error: reason, at }
        })
        return { uid: null, run: { status: 'over-budget', at, reason } }
      }
      const uid = randomUUID()
      const deadline = new Date(now.getTime() + options.timeoutMs + DEADLINE_MARGIN_MS)
      await context.events.append(tx, {
        ticketId,
        author,
        type: 'evaluation.started',
        data: {
          uid,
          machineId,
          maxCost: options.maxCostPerRun,
          deadline: deadline.toISOString(),
          at
        }
      })
      return { uid, run: { status: 'running', at } }
    })
  }

  /** Through the normal spend path, so ticket, project and machine budgets count it. */
  async function bill(engine: Actor, ticketId: Id, machineId: Id, uid: string, amount: number) {
    if (amount > 0) {
      await context.budget.record({ ...engine, machineId }, { ticketId, machineId, amount, uid })
    }
  }

  return { claim, bill }
}
