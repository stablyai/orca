import { randomUUID } from 'node:crypto'
import type { Actor, Database, Id, Queryable } from '../contracts'
import { signedAuthor } from './signed-author'

/** Two edits reached the same field; `kept` arrived first. */
export type SyncConflict = {
  ticketId: Id
  field: string
  kept: unknown
  rejected: unknown
  /** Refused because someone claimed the ticket after this machine last saw it. */
  claimLost?: true
}

type Row = Record<string, unknown>
type Change = {
  id: number
  change_id: string
  table_name: 'tickets' | 'messages' | 'events'
  old_row: Row | null
  new_row: Row
}

const EDITABLE = [
  'title',
  'body',
  'status',
  'priority',
  'workflow_name',
  'reason',
  'project_id'
] as const

const ENGINE: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'member' }

async function createTicket(tx: Queryable, ticket: Row): Promise<void> {
  const columns = `id, project_id, title, body, status, priority, version,
    workflow_name, reason, created_at, updated_at`
  // `number` is left out so the central database assigns it.
  await tx.query(
    `INSERT INTO tickets (${columns})
     SELECT ${columns} FROM jsonb_populate_record(NULL::tickets, $1)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(ticket)]
  )
}

async function updateTicket(tx: Queryable, before: Row, after: Row): Promise<SyncConflict[]> {
  const ticketId = String(after.id)
  const [current] = await tx.query<{ row: Row }>(
    'SELECT to_jsonb(t) AS row FROM tickets t WHERE id = $1 FOR UPDATE',
    [ticketId]
  )
  const conflicts: SyncConflict[] = []
  const staleClaim = Number(after.claim_number) < Number(current.row.claim_number)
  const params: unknown[] = [ticketId]
  const sets: string[] = []
  for (const field of EDITABLE) {
    const kept = current.row[field]
    const wanted = after[field]
    if (before[field] === wanted || kept === wanted) {
      continue
    }
    const claimLost = staleClaim && (field === 'status' || field === 'reason')
    if (claimLost) {
      conflicts.push({ ticketId, field, kept, rejected: wanted, claimLost })
    } else if (kept === before[field]) {
      sets.push(`${field} = $${params.push(wanted)}`)
    } else {
      conflicts.push({ ticketId, field, kept, rejected: wanted })
    }
  }
  if (sets.length > 0) {
    await tx.query(
      `UPDATE tickets SET ${sets.join(', ')}, version = version + 1, updated_at = now()
       WHERE id = $1`,
      params
    )
  }
  return conflicts
}

/** Events keep their ids, but carry the number and version the central database holds. */
async function addEvent(tx: Queryable, event: Row): Promise<void> {
  await tx.query(
    `INSERT INTO events (id, ticket_id, author, type, data, created_at)
     SELECT e.id, e.ticket_id, e.author, e.type,
       CASE e.type
         WHEN 'ticket.created' THEN e.data || jsonb_build_object('number', t.number)
         WHEN 'ticket.updated' THEN e.data || jsonb_build_object('version', t.version)
         ELSE e.data
       END,
       e.created_at
     FROM jsonb_populate_record(NULL::events, $1) e LEFT JOIN tickets t ON t.id = e.ticket_id
     WHERE NOT EXISTS (SELECT 1 FROM events WHERE id = e.id)`,
    [JSON.stringify(event)]
  )
}

async function apply(tx: Queryable, changes: Change[]): Promise<SyncConflict[]> {
  const [fresh] = await tx.query(
    'INSERT INTO applied_changes (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id',
    [changes[0].change_id]
  )
  if (!fresh) {
    return []
  }
  const conflicts: SyncConflict[] = []
  let author = ENGINE
  for (const { table_name: table, old_row: before, new_row: after } of changes) {
    if (table === 'messages') {
      await tx.query(
        `INSERT INTO messages SELECT * FROM jsonb_populate_record(NULL::messages, $1)
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify(after)]
      )
    } else if (table === 'events') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: events.author is a NOT NULL Actor
      author = await signedAuthor(tx, after.author as Actor)
      await addEvent(tx, { ...after, author })
    } else if (before) {
      conflicts.push(...(await updateTicket(tx, before, after)))
    } else {
      await createTicket(tx, after)
    }
  }
  // Last, so the history reads edit first, then what happened to it.
  for (const { ticketId, ...data } of conflicts) {
    await tx.query(
      `INSERT INTO events (id, ticket_id, author, type, data)
       VALUES ($1, $2, $3, 'ticket.conflict', $4)`,
      [randomUUID(), ticketId, JSON.stringify(await signedAuthor(tx, author)), JSON.stringify(data)]
    )
  }
  return conflicts
}

/** Sends the outbox, oldest change first. A change leaves it only after central committed. */
export async function push(
  local: Database,
  central: Database
): Promise<{ pushed: number; conflicts: SyncConflict[] }> {
  let pushed = 0
  const conflicts: SyncConflict[] = []
  for (;;) {
    const changes = await local.query<Change>(
      `SELECT * FROM outbox
       WHERE change_id = (SELECT change_id FROM outbox ORDER BY id LIMIT 1) ORDER BY id`
    )
    if (changes.length === 0) {
      return { pushed, conflicts }
    }
    conflicts.push(...(await central.transaction((tx) => apply(tx, changes))))
    await local.query('DELETE FROM outbox WHERE change_id = $1', [changes[0].change_id])
    pushed += 1
  }
}
