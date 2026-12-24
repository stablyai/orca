import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EngineError,
  STANDING_AGENTS,
  type Actor,
  type EngineContext,
  type Id,
  type ListedPullRequest,
  type Message,
  type NewTicket,
  type Queryable,
  type StandingAgent,
  type Ticket,
  type TicketChanges,
  type TicketFacts,
  type TicketService
} from '../contracts'
import { readAutoStart } from '../auto-start'
import { redactSecrets } from '../redaction'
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
import { refuseHeldElsewhere } from './held-elsewhere'
import { linkTickets } from './linked-tickets'
import { createMirrorTickets } from './mirror-tickets'
import { repeatedFailures } from './repeated-failures'
import {
  FACTS_COLUMN,
  FACTS_JOIN,
  LAST_RUN_JOIN,
  NO_FACTS,
  PLACE_JOIN,
  placeOf,
  type PlaceRow,
  PULL_REQUEST_COLUMN,
  requireSourceUrl,
  saveFacts
} from './ticket-facts'
import { ticketOutcomes } from './ticket-outcomes'
import { toTicket, type TicketRow } from './ticket-row'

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

type ListedRow = TicketRow &
  PlaceRow & {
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

  /** Internal when it is for a standing agent. */
  async function add(
    actor: Actor,
    ticket: NewTicket,
    assignedTo: StandingAgent | null
  ): Promise<Ticket> {
    requireCreate(actor)
    requireText(ticket.title, 'title')
    requireText(ticket.projectId, 'projectId')
    const sourceUrl = ticket.sourceUrl == null ? null : requireSourceUrl(ticket.sourceUrl)
    const internal = assignedTo !== null
    return context.db.transaction(async (tx) => {
      await checkFields(tx, ticket)
      const at = now()
      const awaitingLaunch = !(await readAutoStart(tx))
      const [row] = await tx.query<TicketRow>(
        `INSERT INTO tickets
           (id, project_id, title, body, priority, workflow_name, created_at, updated_at,
            awaiting_launch, internal, assigned_to)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, $9, $10) RETURNING *`,
        [
          randomUUID(),
          ticket.projectId,
          redactSecrets(ticket.title),
          redactSecrets(ticket.body ?? ''),
          ticket.priority ?? 0,
          ticket.workflowName ?? null,
          at,
          awaitingLaunch,
          internal,
          assignedTo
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
          ...(awaitingLaunch ? { awaitingLaunch } : {}),
          ...(internal ? { internal, assignedTo } : {})
        }
      })
      return created
    })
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
        `SELECT tickets.*, ${FACTS_COLUMN}, ${PULL_REQUEST_COLUMN}, r.*, s.*
         FROM tickets ${FACTS_JOIN} ${LAST_RUN_JOIN} ${PLACE_JOIN} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY number`,
        params
      )
      return rows.map((row) => ({
        ...toTicket(row),
        facts: row.facts,
        pullRequest: row.pull_request,
        ...lastRunOf(row),
        ...placeOf(row)
      }))
    },
    get: readable,
    create: (actor, ticket) => add(actor, ticket, null),
    async createInternal(actor, ticket) {
      if (!STANDING_AGENTS.includes(ticket.assignedTo)) {
        throw new EngineError('invalid', `assignedTo is one of ${STANDING_AGENTS.join(', ')}`)
      }
      if ('sourceUrl' in ticket) {
        throw new EngineError('invalid', 'An internal ticket has no source link')
      }
      return add(actor, ticket, ticket.assignedTo)
    },
    async update(actor, ticketId, expectedVersion, changes) {
      const entries = COLUMNS.filter(([key]) => changes[key] !== undefined).map(([key, column]) => {
        const value = changes[key]
        return { key, column, value: typeof value === 'string' ? redactSecrets(value) : value }
      })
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
        await refuseHeldElsewhere(tx, ticketId)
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
    mirror: createMirrorTickets(context),
    link: (actor, ticketId, toTicketId) => linkTickets(context, actor, ticketId, toTicketId),
    async comment(actor, ticketId, body, id = randomUUID()) {
      requireMultiLine(requireText(body, 'body'), 'body')
      return context.db.transaction(async (tx) => {
        await requireWrite(tx, actor, ticketId, now())
        await load(tx, ticketId)
        const [row] = await tx.query<MessageRow>(
          `INSERT INTO messages (id, ticket_id, author_id, body, created_at)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING RETURNING *`,
          [id, ticketId, actor.memberId, redactSecrets(body), now()]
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
