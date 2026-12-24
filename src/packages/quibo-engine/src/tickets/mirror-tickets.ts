import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EngineError,
  EXTERNAL_HOLDERS,
  EXTERNAL_PHASES,
  type Actor,
  type EngineContext,
  type ExternalTicket,
  type MirroredTicket,
  type MirrorOutcome,
  type MirrorTickets,
  type Queryable
} from '../contracts'
import { redactSecrets } from '../redaction'
import { forbid, requireMultiLine, requireSingleLine } from './access'
import { NO_FACTS, plainHttpsUrl, saveFacts } from './ticket-facts'
import type { TicketRow } from './ticket-row'

const MAX_TICKETS = 2_000

const httpsUrl = z
  .string()
  .refine((value) => plainHttpsUrl(value) !== null, 'must be a plain https link')
const pullRequest = z.object({
  repo: z.string().min(1).max(200),
  number: z.number().int().positive(),
  url: httpsUrl.nullable(),
  state: z.enum(['open', 'draft', 'merged', 'closed']).nullable(),
  ci: z.enum(['passing', 'failing', 'pending']).nullable(),
  review: z.enum(['approved', 'changes', 'pending', 'none']).nullable()
})
const mirrored = z
  .object({
    id: z.string().min(1).max(200).nullable(),
    key: z.string().min(1).max(50).nullable(),
    heldBy: z.enum(EXTERNAL_HOLDERS).nullable(),
    title: z.string().trim().min(1).max(2_000),
    body: z.string().max(20_000),
    projectId: z.string().min(1),
    priority: z.number().int(),
    workflowName: z.string().nullable(),
    phase: z.enum(EXTERNAL_PHASES),
    status: z.string().max(200).nullable(),
    url: httpsUrl.nullable(),
    pullRequests: z.array(pullRequest).max(50),
    createdAt: z.iso.datetime({ offset: true }).nullable().default(null)
  })
  .refine(({ id, key }) => id !== null || key !== null, 'needs an id or a key')
const inputSchema = z.object({
  tickets: z.array(mirrored).max(MAX_TICKETS),
  dryRun: z.boolean()
})

type Known = TicketRow & { external_text: string | null; claim_number: number }

const textHash = (title: string, body: string): string =>
  createHash('sha256')
    .update(JSON.stringify([title, body]))
    .digest('hex')

const sayOf = ({
  phase,
  status,
  url,
  pullRequests,
  createdAt
}: MirroredTicket): ExternalTicket => ({
  phase,
  status,
  url,
  pullRequests,
  createdAt
})

function parseInput(input: unknown): z.infer<typeof inputSchema> {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) {
    throw new EngineError('invalid', z.prettifyError(parsed.error))
  }
  const seen = new Set<string>()
  for (const { id, key, title, body } of parsed.data.tickets) {
    requireSingleLine(title, 'title')
    requireMultiLine(body, 'body')
    for (const name of [id && `id ${id}`, key && `key ${key}`]) {
      if (name && seen.has(name)) {
        throw new EngineError('invalid', `Two tickets have the ${name}`)
      }
      if (name) {
        seen.add(name)
      }
    }
  }
  return parsed.data
}

/** An agent must not decide which tickets count as Quibo's; the computer that runs them may. */
function requireMirror(actor: Actor): void {
  const manager = actor.role === 'owner' || actor.role === 'admin'
  if (!manager || !['person', 'engine', 'machine'].includes(actor.kind)) {
    forbid('Only an owner or admin can bring in tickets from another tool')
  }
}

/** Quibo works on it, or a person closed it here: their word stands from then on. */
const isQuibos = (row: Known): boolean =>
  !row.awaiting_launch || (row.held_by === null && row.status !== 'open')

/** What the sync may write on a ticket that exists; empty when it already says all this. */
function changesTo(row: Known, item: MirroredTicket): Record<string, unknown> {
  const wanted: Record<string, unknown> = {
    external_id: item.id ?? row.external_id,
    external_key: item.key ?? row.external_key
  }
  if (!isQuibos(row)) {
    wanted.held_by = item.heldBy
    wanted.status = item.heldBy === 'finished' ? 'done' : 'open'
    const untouched = row.held_by !== null || row.external_text === textHash(row.title, row.body)
    if (untouched) {
      wanted.title = item.title
      wanted.body = item.body
      wanted.external_text = textHash(item.title, item.body)
    }
  }
  const now: Record<string, unknown> = { ...row }
  return Object.fromEntries(
    Object.entries(wanted).filter(([column, value]) => now[column] !== value)
  )
}

export function createMirrorTickets(context: EngineContext): MirrorTickets {
  async function find(tx: Queryable, { id, key, url }: MirroredTicket): Promise<Known[]> {
    const found = await tx.query<Known>(
      'SELECT * FROM tickets WHERE external_id = $1 OR external_key = $2 FOR UPDATE',
      [id, key]
    )
    // One a person made from the same card before the first sync.
    return found.length > 0 || !url
      ? found
      : tx.query<Known>(
          `SELECT * FROM tickets WHERE external_id IS NULL AND external_key IS NULL
             AND status <> 'cancelled'
             AND id IN (SELECT ticket_id FROM ticket_facts WHERE source_url = $1)
           ORDER BY number LIMIT 1 FOR UPDATE`,
          [plainHttpsUrl(url)]
        )
  }

  async function add(tx: Queryable, actor: Actor, item: MirroredTicket, at: Date): Promise<number> {
    const id = randomUUID()
    const [row] = await tx.query<{ number: number }>(
      `INSERT INTO tickets
         (id, project_id, title, body, status, priority, workflow_name, created_at, updated_at,
          awaiting_launch, external_id, external_key, held_by, external, external_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, true, $9, $10, $11, $12, $13)
       RETURNING number`,
      [
        id,
        item.projectId,
        item.title,
        item.body,
        item.heldBy === 'finished' ? 'done' : 'open',
        item.priority,
        item.workflowName,
        at,
        item.id,
        item.key,
        item.heldBy,
        JSON.stringify(sayOf(item)),
        textHash(item.title, item.body)
      ]
    )
    if (item.url) {
      await saveFacts(tx, id, { ...NO_FACTS, sourceUrl: plainHttpsUrl(item.url) })
    }
    await say(tx, actor, id, item, true)
    return row.number
  }

  const say = (
    tx: Queryable,
    actor: Actor,
    ticketId: string,
    item: MirroredTicket,
    created: boolean
  ) =>
    context.events.append(tx, {
      ticketId,
      author: actor,
      type: 'ticket.mirrored',
      data: { created, key: item.key, heldBy: item.heldBy, phase: item.phase, status: item.status }
    })

  async function mirror(
    tx: Queryable,
    actor: Actor,
    item: MirroredTicket,
    dryRun: boolean
  ): Promise<MirrorOutcome> {
    const at = context.clock.now()
    const { id, key } = item
    const rows = await find(tx, item)
    const [row] = rows
    if (!row) {
      const number = dryRun ? null : await add(tx, actor, item, at)
      return { id, key, action: 'created', number, note: null }
    }
    const differs =
      rows.length > 1 ||
      (id !== null && row.external_id !== null && row.external_id !== id) ||
      (key !== null && row.external_key !== null && row.external_key !== key)
    if (differs) {
      const numbers = rows.map(({ number }) => `#${number}`).join(' and ')
      return {
        id,
        key,
        action: 'conflict',
        number: null,
        note: `Its id and key are not both of ${numbers}`
      }
    }
    const changes = changesTo(row, item)
    const [{ same }] = await tx.query<{ same: boolean }>(
      'SELECT external IS NOT DISTINCT FROM $2::jsonb AS same FROM tickets WHERE id = $1',
      [row.id, JSON.stringify(sayOf(item))]
    )
    const kept = isQuibos(row)
    const note = kept
      ? row.awaiting_launch
        ? `Quibo's ticket is ${row.status}`
        : 'Launched in Quibo'
      : null
    if (same && Object.keys(changes).length === 0) {
      return { id, key, action: kept ? 'kept' : 'unchanged', number: row.number, note }
    }
    if (!dryRun) {
      const params: unknown[] = [row.id, JSON.stringify(sayOf(item)), at]
      const sets = Object.entries(changes).map(
        ([column, value]) => `${column} = $${params.push(value)}`
      )
      await tx.query(
        // A run under way updates its ticket by version, so its version is left alone.
        `UPDATE tickets SET ${['external = $2', 'updated_at = $3', ...sets].join(', ')}
           ${kept ? '' : ', version = version + 1'} WHERE id = $1`,
        params
      )
      await say(tx, actor, row.id, item, false)
    }
    return { id, key, action: kept ? 'kept' : 'updated', number: row.number, note }
  }

  return async (actor, input) => {
    requireMirror(actor)
    const { tickets, dryRun } = parseInput(input)
    return context.db.transaction(async (tx) => {
      const [copy] = await tx.query('SELECT 1 FROM sync_state LIMIT 1')
      if (copy) {
        throw new EngineError('invalid', 'This engine is a local copy: run it on the central one')
      }
      // One sync at a time, so two runs cannot both create a ticket.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('quibo.mirror-tickets'))`)
      await tx.query(`SELECT set_config('quibo.mirroring', 'on', true)`)
      const workflows = await tx.query<{ name: string }>(
        'SELECT name FROM workflows WHERE NOT disabled'
      )
      const known = new Set(workflows.map(({ name }) => name))
      const outcomes: MirrorOutcome[] = []
      for (const ticket of tickets) {
        const { workflowName } = ticket
        const clean = {
          ...ticket,
          title: redactSecrets(ticket.title),
          body: redactSecrets(ticket.body),
          workflowName: workflowName && known.has(workflowName) ? workflowName : null
        }
        outcomes.push(await mirror(tx, actor, clean, dryRun))
      }
      return outcomes
    })
  }
}
