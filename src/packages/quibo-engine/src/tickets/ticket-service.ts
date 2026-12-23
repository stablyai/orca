import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type Id,
  type ListedPullRequest,
  type Message,
  type Queryable,
  type Ticket,
  type TicketChanges,
  type TicketFacts,
  type TicketService,
  type TicketStatus
} from '../contracts'
import { readAutoStart } from '../auto-start'
import {
  forbid,
  requireCreate,
  requireMultiLine,
  requireRead,
  requireText,
  requireWrite
} from './access'
import { checkFields } from './check-fields'
import { toEvent, type EventRow } from './event-store'
import { repeatedFailures } from './repeated-failures'
import {
  FACTS_COLUMN,
  FACTS_JOIN,
  LAST_RUN_JOIN,
  NO_FACTS,
  PULL_REQUEST_COLUMN,
  requireSourceUrl,
  saveFacts
} from './ticket-facts'
import { ticketOutcomes } from './ticket-outcomes'

const failuresQuerySchema = z.object({ from: z.iso.datetime() })

const COLUMNS: readonly (readonly [keyof TicketChanges, string])[] = [
  ['title', 'title'],
  ['body', 'body'],
  ['status', 'status'],
  ['priority', 'priority'],
  ['workflowName', 'workflow_name'],
  ['reason', 'reason'],
  ['projectId', 'project_id']
]

type TicketRow = {
  id: string
  number: number
  project_id: string
  title: string
  body: string
  status: TicketStatus
  priority: number
  version: number
  workflow_name: string | null
  reason: string | null
  awaiting_launch: boolean
  created_at: Date
  updated_at: Date
}

type ListedRow = TicketRow & {
  claim_number: number
  facts: TicketFacts | null
  pull_request: ListedPullRequest | null
  run_machine_id: string | null
  run_claimed_at: Date | null
}

type MessageRow = {
  id: string
  ticket_id: string
  author_id: string | null
  body: string
  created_at: Date
}

function toTicket(row: TicketRow): Ticket {
  return {
    id: row.id,
    number: row.number,
    projectId: row.project_id,
    title: row.title,
    body: row.body,
    status: row.status,
    priority: row.priority,
    version: row.version,
    workflowName: row.workflow_name,
    reason: row.reason,
    awaitingLaunch: row.awaiting_launch,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  }
}

/** Left out when it ran but its history does not say where. */
function lastRunOf(row: ListedRow): Pick<Ticket, 'lastRun'> {
  if (row.run_machine_id && row.run_claimed_at) {
    const claimedAt = row.run_claimed_at.toISOString()
    return { lastRun: { machineId: row.run_machine_id, claimedAt } }
  }
  return row.claim_number > 0 ? {} : { lastRun: null }
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    ticketId: row.ticket_id,
    authorId: row.author_id,
    body: row.body,
    createdAt: row.created_at.toISOString()
  }
}

async function load(db: Queryable, ticketId: Id): Promise<Ticket> {
  const [row] = await db.query<TicketRow>('SELECT * FROM tickets WHERE id = $1', [ticketId])
  if (!row) {
    throw new EngineError('not-found', 'No such ticket')
  }
  return toTicket(row)
}

export function createTicketService(context: EngineContext): TicketService {
  const now = () => context.clock.now()

  async function readable(actor: Actor, ticketId: Id): Promise<Ticket> {
    await requireRead(context.db, actor, ticketId, now())
    return load(context.db, ticketId)
  }

  return {
    async list(actor, filter = {}) {
      const params: unknown[] = []
      const where: string[] = []
      if (filter.projectId !== undefined) {
        where.push(`project_id = $${params.push(filter.projectId)}`)
      }
      if (filter.status !== undefined) {
        where.push(`status = $${params.push(filter.status)}`)
      }
      if (actor.role === 'cloud-runner') {
        where.push(
          `id IN (SELECT ticket_id FROM claims WHERE machine_id = $${params.push(actor.machineId)}
           AND expires_at > $${params.push(now())})`
        )
      }
      const rows = await context.db.query<ListedRow>(
        `SELECT tickets.*, ${FACTS_COLUMN}, ${PULL_REQUEST_COLUMN}, r.*
         FROM tickets ${FACTS_JOIN} ${LAST_RUN_JOIN} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY number`,
        params
      )
      return rows.map((row) => ({
        ...toTicket(row),
        facts: row.facts,
        pullRequest: row.pull_request,
        ...lastRunOf(row)
      }))
    },
    get: readable,
    async create(actor, ticket) {
      requireCreate(actor)
      requireText(ticket.title, 'title')
      requireText(ticket.projectId, 'projectId')
      const sourceUrl = ticket.sourceUrl == null ? null : requireSourceUrl(ticket.sourceUrl)
      return context.db.transaction(async (tx) => {
        await checkFields(tx, ticket)
        const at = now()
        const awaitingLaunch = !(await readAutoStart(tx))
        const [row] = await tx.query<TicketRow>(
          `INSERT INTO tickets
             (id, project_id, title, body, priority, workflow_name, created_at, updated_at,
              awaiting_launch)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8) RETURNING *`,
          [
            randomUUID(),
            ticket.projectId,
            ticket.title,
            ticket.body ?? '',
            ticket.priority ?? 0,
            ticket.workflowName ?? null,
            at,
            awaitingLaunch
          ]
        )
        const created = toTicket(row)
        if (sourceUrl) {
          await saveFacts(tx, created.id, { ...NO_FACTS, sourceUrl })
        }
        await context.events.append(tx, {
          ticketId: created.id,
          author: actor,
          type: 'ticket.created',
          data: {
            number: created.number,
            projectId: created.projectId,
            title: created.title,
            ...(awaitingLaunch ? { awaitingLaunch } : {})
          }
        })
        return created
      })
    },
    async update(actor, ticketId, expectedVersion, changes) {
      const entries = COLUMNS.filter(([key]) => changes[key] !== undefined).map(
        ([key, column]) => ({ key, column, value: changes[key] })
      )
      if (entries.length === 0) {
        throw new EngineError('invalid', 'Nothing to change')
      }
      if (
        actor.role === 'cloud-runner' &&
        entries.some(({ key }) => key !== 'status' && key !== 'reason')
      ) {
        forbid('A cloud runner can only report status')
      }
      return context.db.transaction(async (tx) => {
        await requireWrite(tx, actor, ticketId, now())
        await checkFields(tx, changes)
        const params: unknown[] = [ticketId, expectedVersion, now()]
        const sets = entries.map(({ column, value }) => `${column} = $${params.push(value)}`)
        const [row] = await tx.query<TicketRow>(
          `UPDATE tickets SET ${sets.join(', ')}, version = version + 1, updated_at = $3
           WHERE id = $1 AND version = $2 RETURNING *`,
          params
        )
        if (!row) {
          await load(tx, ticketId)
          throw new EngineError('stale-version', 'The ticket changed since you read it')
        }
        const updated = toTicket(row)
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'ticket.updated',
          data: {
            version: updated.version,
            changes: Object.fromEntries(entries.map(({ key, value }) => [key, value]))
          }
        })
        return updated
      })
    },
    async comment(actor, ticketId, body, id = randomUUID()) {
      requireMultiLine(requireText(body, 'body'), 'body')
      return context.db.transaction(async (tx) => {
        await requireWrite(tx, actor, ticketId, now())
        await load(tx, ticketId)
        const [row] = await tx.query<MessageRow>(
          `INSERT INTO messages (id, ticket_id, author_id, body, created_at)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING RETURNING *`,
          [id, ticketId, actor.memberId, body, now()]
        )
        if (!row) {
          const [first] = await tx.query<MessageRow>('SELECT * FROM messages WHERE id = $1', [id])
          return toMessage(first)
        }
        const message = toMessage(row)
        await context.events.append(tx, {
          ticketId,
          author: actor,
          type: 'ticket.commented',
          data: { messageId: message.id }
        })
        return message
      })
    },
    async comments(actor, ticketId) {
      await readable(actor, ticketId)
      const rows = await context.db.query<MessageRow>(
        'SELECT * FROM messages WHERE ticket_id = $1 ORDER BY created_at, id',
        [ticketId]
      )
      return rows.map(toMessage)
    },
    async history(actor, ticketId) {
      await readable(actor, ticketId)
      const rows = await context.db.query<EventRow>(
        'SELECT * FROM events WHERE ticket_id = $1 ORDER BY sequence',
        [ticketId]
      )
      return rows.map(toEvent)
    },
    async outcomes(actor, query = {}) {
      if (actor.role === 'cloud-runner') {
        forbid('A cloud runner only sees its own tickets')
      }
      return ticketOutcomes(context.db, query, now())
    },
    async repeatedFailures(actor, query) {
      if (actor.role === 'cloud-runner') {
        forbid('A cloud runner only sees its own tickets')
      }
      const parsed = failuresQuerySchema.safeParse(query)
      if (!parsed.success) {
        throw new EngineError('invalid', z.prettifyError(parsed.error))
      }
      return repeatedFailures(context.db, parsed.data.from)
    }
  }
}
