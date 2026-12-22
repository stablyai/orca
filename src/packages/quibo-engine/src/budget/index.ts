import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type Budget,
  type BudgetScope,
  type BudgetService,
  type EngineContext,
  type Id,
  type Queryable,
  type Spend
} from '../contracts'
import { forbid, requireRead } from '../tickets/access'
import { addSessionUsage, runUsageSchema } from './session-usage'
import { usageTotals } from './usage-totals'

const amount = z.number().nonnegative().max(1e12)
const id = z.string().min(1).max(200)

const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('global'), id: z.null() }),
  z.object({ kind: z.literal('ticket'), id }),
  z.object({ kind: z.literal('machine'), id }),
  z.object({ kind: z.literal('project'), id })
])

const budgetSchema = z.object({
  scope: scopeSchema,
  tiers: z.array(amount.positive()).max(20),
  limit: amount
})

const spendSchema = z
  .object({
    ticketId: id,
    machineId: id,
    amount,
    uid: z.uuid().optional(),
    usage: runUsageSchema.optional()
  })
  .refine(({ uid, usage }) => uid || !usage, 'Usage needs a uid, or a retry would count it twice')

const usageQuerySchema = z.object({
  by: z.enum(['ticket', 'model', 'agent', 'week']),
  ticketId: id.optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional()
})

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new EngineError('invalid', z.prettifyError(result.error))
  }
  return result.data
}

const SCOPE_TABLES = { ticket: 'tickets', machine: 'machines', project: 'projects' } as const

/** Spend rows `s` (joined to their ticket `t`) that count against the scope `b`. */
const IN_SCOPE = `(b.scope_kind = 'global'
  OR (b.scope_kind = 'ticket' AND s.ticket_id = b.scope_id)
  OR (b.scope_kind = 'machine' AND s.machine_id = b.scope_id)
  OR (b.scope_kind = 'project' AND t.project_id = b.scope_id))`

/** Every budget with its spend, summed in SQL so decimal amounts stay exact. */
const BUDGETS = `SELECT b.scope_kind, b.scope_id, b.tiers, b.limit_amount, total.spent
  FROM budgets b CROSS JOIN LATERAL (
    SELECT coalesce(sum(s.amount), 0) AS spent
    FROM spend s JOIN tickets t ON t.id = s.ticket_id WHERE ${IN_SCOPE}
  ) total`

type BudgetRow = {
  scope_kind: BudgetScope['kind']
  scope_id: string | null
  tiers: number[]
  limit_amount: number
  spent: number
}

const toBudget = (row: BudgetRow): Budget => ({
  scope: { kind: row.scope_kind, id: row.scope_id },
  tiers: row.tiers,
  limit: row.limit_amount,
  spent: row.spent
})

async function requireExists(
  db: Queryable,
  kind: keyof typeof SCOPE_TABLES,
  entityId: Id
): Promise<void> {
  const rows = await db.query(`SELECT 1 FROM ${SCOPE_TABLES[kind]} WHERE id = $1`, [entityId])
  if (rows.length === 0) {
    throw new EngineError('not-found', `No ${kind} ${entityId}`)
  }
}

/** Machines and agents act only for their own machine; people and the engine for any. */
function mayActFor(actor: Actor, machineId: Id): boolean {
  if (actor.role === 'viewer') {
    return false
  }
  const anyMachine =
    actor.kind === 'engine' || (actor.kind === 'person' && actor.role !== 'cloud-runner')
  return anyMachine || actor.machineId === machineId
}

/** The hard stop: why a cloud machine may not spend on the ticket, or null. Computers are never stopped. */
export async function cloudBudgetRefusal(
  db: Queryable,
  ticketId: Id,
  machineId: Id
): Promise<string | null> {
  // Narrowest budget first, so the reason names the most specific one. Tiers never refuse.
  const [full] = await db.query<Pick<BudgetRow, 'scope_kind' | 'spent' | 'limit_amount'>>(
    'SELECT * FROM quibo_full_cloud_budgets($1, $2) LIMIT 1',
    [ticketId, machineId]
  )
  if (!full) {
    return null
  }
  const name = full.scope_kind === 'global' ? 'overall' : full.scope_kind
  return `The ${name} budget is used up: ${full.spent} spent of ${full.limit_amount}`
}

export function createBudgetService(context: EngineContext): BudgetService {
  return {
    async list(actor) {
      if (actor.role === 'cloud-runner') {
        forbid('A cloud runner cannot read budgets')
      }
      const rows = await context.db.query<BudgetRow>(`${BUDGETS} ORDER BY b.scope_kind, b.scope_id`)
      return rows.map(toBudget)
    },

    async set(actor, budget) {
      const manager = actor.role === 'owner' || actor.role === 'admin'
      // A runner or agent token must not be able to raise its own limit.
      if (!manager || (actor.kind !== 'person' && actor.kind !== 'engine')) {
        forbid('Only an owner or admin can change budgets')
      }
      const { scope, tiers, limit } = parse(budgetSchema, budget)
      const sorted = [...new Set(tiers)].sort((a, b) => a - b)
      return context.db.transaction(async (tx) => {
        if (scope.kind !== 'global') {
          await requireExists(tx, scope.kind, scope.id)
        }
        await tx.query(
          `INSERT INTO budgets (scope_kind, scope_id, tiers, limit_amount)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (scope_kind, scope_id)
           DO UPDATE SET tiers = excluded.tiers, limit_amount = excluded.limit_amount`,
          [scope.kind, scope.id, JSON.stringify(sorted), limit]
        )
        const [row] = await tx.query<BudgetRow>(
          `${BUDGETS} WHERE b.scope_kind = $1 AND b.scope_id IS NOT DISTINCT FROM $2`,
          [scope.kind, scope.id]
        )
        await context.events.append(tx, {
          ticketId: scope.kind === 'ticket' ? scope.id : null,
          author: actor,
          type: 'budget.set',
          data: { scope, tiers: sorted, limit }
        })
        return toBudget(row)
      })
    },

    async record(actor, spend) {
      const { ticketId, machineId, amount: cost, uid, usage } = parse(spendSchema, spend)
      // Agents are left out: invented spend would stop every other claim.
      if (actor.kind === 'agent' || !mayActFor(actor, machineId)) {
        forbid('This actor cannot record spend for that machine')
      }
      await context.db.transaction(async (tx) => {
        await requireExists(tx, 'ticket', ticketId)
        await requireExists(tx, 'machine', machineId)
        const at = context.clock.now()
        const newUsage =
          usage && uid ? await addSessionUsage(tx, { ticketId, machineId, uid, at }, usage) : false
        if (usage && !newUsage) {
          return
        }
        if (usage?.models.every(({ costUsd }) => costUsd === null)) {
          // The event is what makes other computers fetch the row.
          await context.events.append(tx, {
            ticketId,
            author: actor,
            type: 'usage.recorded',
            data: { machineId, cost: null }
          })
          return
        }
        // No live claim is required: a run that lost its claim has still cost money.
        const added = await tx.query(
          `INSERT INTO spend (ticket_id, machine_id, amount, at, uid)
           VALUES ($1, $2, $3, $4, COALESCE($5, gen_random_uuid()::text))
           ON CONFLICT (uid) DO NOTHING RETURNING uid`,
          [ticketId, machineId, cost, at, uid ?? null]
        )
        if (added.length === 0) {
          return
        }
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'spend.recorded',
          data: { machineId, amount: cost }
        })
      })
    },

    async spend(actor, scope) {
      const { kind, id: scopeId } = parse(scopeSchema, scope)
      if (actor.role === 'cloud-runner') {
        if (kind !== 'ticket') {
          forbid('A cloud runner only sees its own tickets')
        }
        await requireRead(context.db, actor, scopeId, context.clock.now())
      }
      const rows = await context.db.query<{
        ticket_id: string
        machine_id: string
        amount: number
        at: Date
      }>(
        `SELECT s.ticket_id, s.machine_id, s.amount, s.at
         FROM spend s JOIN tickets t ON t.id = s.ticket_id
         CROSS JOIN (SELECT $1::text AS scope_kind, $2::text AS scope_id) b
         WHERE ${IN_SCOPE} ORDER BY s.id`,
        [kind, scopeId]
      )
      return rows.map((row): Spend => ({
        ticketId: row.ticket_id,
        machineId: row.machine_id,
        amount: row.amount,
        at: row.at.toISOString()
      }))
    },

    async usage(actor, query) {
      const { by, ticketId, from, to } = parse(usageQuerySchema, query)
      if (actor.role === 'cloud-runner') {
        if (!ticketId) {
          forbid('A cloud runner only sees its own tickets')
        }
        await requireRead(context.db, actor, ticketId, context.clock.now())
      }
      const totals = await usageTotals(context.db, { by, ticketId, from, to })
      return { currency: 'USD', by, totals }
    },

    async mayClaim(actor, ticketId, machineId) {
      if (!mayActFor(actor, machineId)) {
        forbid('This actor cannot claim for that machine')
      }
      const [ticket] = await context.db.query('SELECT 1 FROM tickets WHERE id = $1', [ticketId])
      if (!ticket) {
        throw new EngineError('not-found', `No ticket ${ticketId}`)
      }
      const [machine] = await context.db.query<{
        kind: 'computer' | 'cloud'
        blocked_reason: string | null
      }>('SELECT kind, blocked_reason FROM machines WHERE id = $1', [machineId])
      if (!machine) {
        throw new EngineError('not-found', `No machine ${machineId}`)
      }
      // Set by the machine itself, which is how a subscription limit reaches the engine.
      if (machine.blocked_reason) {
        return {
          allowed: false,
          reason: `This machine stopped claiming: ${machine.blocked_reason}`
        }
      }
      const reason = await cloudBudgetRefusal(context.db, ticketId, machineId)
      return reason ? { allowed: false, reason } : { allowed: true }
    }
  }
}
