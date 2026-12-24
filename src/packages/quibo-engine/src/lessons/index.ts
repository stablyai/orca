import { randomUUID } from 'node:crypto'
import { appendFile } from 'node:fs/promises'
import { z } from 'zod'
import { cloudBudgetRefusal } from '../budget'
import type { Actor, EngineContext, Id, Ticket } from '../contracts'
import { mayRecordForTickets } from '../tickets/access'
import { HeadlessFailedError } from '../triage/headless-claude'
import { askForLesson, oneLine, type Lesson } from './agent'
import { lessonOptions } from './options'

const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const PASS_MS = 60_000
/** A ticket closed just before a restart still gets its lesson; older ones never do. */
const LOOK_BACK_MS = 60 * 60_000
const dispatcherSchema = z.object({ machineId: z.string().optional() })

const entryOf = (ticket: Ticket, { costTime, missing, prevention }: Lesson, at: Date): string =>
  `
## #${ticket.number} ${oneLine(ticket.title, 200)} (${at.toISOString().slice(0, 10)})

- Cost time: ${costTime}
- Missing: ${missing}
- Would have prevented it: ${prevention}
`

/** When a ticket is done, an agent writes for the lead what it teaches into one file per organisation. */
export function createLessons(context: EngineContext) {
  const options = lessonOptions.parse(context.config.options.lessons ?? {})
  const { file } = options
  const abort = new AbortController()
  let timer: NodeJS.Timeout | undefined
  let working: Promise<void> | null = null

  const record = (ticketId: Id, type: string, data: Record<string, unknown>) =>
    context.db.transaction((tx) =>
      context.events.append(tx, {
        ticketId,
        author: ENGINE,
        type: `lesson.${type}`,
        data: { ...data, at: context.clock.now().toISOString() }
      })
    )

  /** Each once, on the machine that worked on it last, so linked engines do not both write it. */
  const newlyDone = (since: Date, machineId: Id) =>
    context.db.query<{ id: Id }>(
      `SELECT t.id FROM tickets t
       CROSS JOIN LATERAL (
         SELECT max(created_at) AS at, max(sequence) AS sequence FROM events
         WHERE ticket_id = t.id AND type = 'ticket.updated' AND data->'changes'->>'status' = 'done'
       ) done
       WHERE t.status = 'done' AND t.updated_at >= $1 AND done.at >= $1
         AND NOT EXISTS (SELECT 1 FROM events WHERE ticket_id = t.id
           AND type LIKE 'lesson.%' AND sequence > done.sequence)
         AND $2 = (SELECT data->>'machineId' FROM events
           WHERE ticket_id = t.id AND type = 'claim.claimed' ORDER BY sequence DESC LIMIT 1)
       ORDER BY done.at`,
      [since, machineId]
    )

  async function refusal(ticketId: Id, machineId: Id): Promise<string | null> {
    const overBudget = await cloudBudgetRefusal(context.db, ticketId, machineId)
    if (overBudget) {
      return overBudget
    }
    const { maxCost, maxCostPerRun, budgetWindowHours } = options
    // A run that never said what it cost counts at the most it could spend.
    const [{ spent }] = await context.db.query<{ spent: number }>(
      `SELECT coalesce(sum(coalesce(
         (e.data->>'cost')::numeric, (s.data->>'maxCost')::numeric)), 0)::float8 AS spent
       FROM events s LEFT JOIN events e ON e.ticket_id = s.ticket_id
         AND e.type <> 'lesson.started' AND e.type LIKE 'lesson.%'
         AND e.data->>'uid' = s.data->>'uid'
       WHERE s.type = 'lesson.started' AND (s.data->>'at')::timestamptz > $1`,
      [new Date(context.clock.now().getTime() - budgetWindowHours * 3_600_000)]
    )
    return spent + maxCostPerRun > maxCost
      ? `The lessons budget is used up: $${spent.toFixed(2)} of $${maxCost.toFixed(2)} in ${budgetWindowHours}h`
      : null
  }

  async function learnFrom(ticketId: Id, machineId: Id, path: string): Promise<void> {
    const refused = await refusal(ticketId, machineId)
    if (refused) {
      await record(ticketId, 'refused', { text: refused })
      return
    }
    const uid = randomUUID()
    await record(ticketId, 'started', { uid, machineId, maxCost: options.maxCostPerRun })
    let cost: number | null = 0
    const bill = async () => {
      if (cost) {
        const spend = { ticketId, machineId, amount: cost, uid }
        await context.budget.record({ ...ENGINE, machineId }, spend)
      }
    }
    try {
      // Before the agent is paid: a file that cannot be written fails here.
      await appendFile(path, '')
      const [ticket, comments, history] = await Promise.all([
        context.tickets.get(ENGINE, ticketId),
        context.tickets.comments(ENGINE, ticketId),
        context.tickets.history(ENGINE, ticketId)
      ])
      abort.signal.throwIfAborted()
      cost = null
      const about = { ticket, comments, history }
      const { lesson, cost: reported } = await askForLesson(context, options, about, abort.signal)
      cost = reported
      if (lesson) {
        await appendFile(path, entryOf(ticket, lesson, context.clock.now()))
      }
      const text = lesson
        ? `Lesson added: ${lesson.prevention}`
        : 'This ticket taught nothing new, so no lesson was added'
      await record(ticketId, lesson ? 'added' : 'skipped', { uid, cost, text })
    } catch (error) {
      if (error instanceof HeadlessFailedError) {
        cost = error.cost
      } else if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        cost = 0
      }
      const said = error instanceof Error ? error.message : String(error)
      const text = abort.signal.aborted
        ? 'The engine stopped before the lesson was written'
        : `The lesson was not written: ${oneLine(said, 500)}`
      await record(ticketId, 'failed', { uid, cost, text })
    }
    await bill()
  }

  async function pass(since: Date, path: string): Promise<void> {
    const machineId = dispatcherSchema.safeParse(context.config.options.dispatcher).data?.machineId
    if (!machineId || !(await mayRecordForTickets(context.db, machineId))) {
      return
    }
    // One at a time, so the budget and the file need no lock.
    for (const { id } of await newlyDone(since, machineId)) {
      if (abort.signal.aborted) {
        return
      }
      await learnFrom(id, machineId, path)
    }
  }

  return {
    watch(everyMs = PASS_MS) {
      if (!file) {
        return
      }
      const since = new Date(context.clock.now().getTime() - LOOK_BACK_MS)
      timer = setInterval(() => {
        working ??= pass(since, file)
          .catch((error: unknown) => console.error('[lessons] pass failed', error))
          .finally(() => (working = null))
      }, everyMs)
      timer.unref()
    },
    async stop() {
      clearInterval(timer)
      abort.abort()
      await working
    }
  }
}
