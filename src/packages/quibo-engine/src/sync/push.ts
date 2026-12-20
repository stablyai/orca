import { randomUUID } from 'node:crypto'
import type { Actor, Database, Id, Queryable } from '../contracts'
import { pushRecord, unlessRefused, type RecordTable } from './push-records'
import { discard, missingOnCentral } from './discard-refused'
import { signedAuthor } from './signed-author'

/** Two edits reached the same field; `kept` arrived first. */
export type SyncConflict = {
  /** Null for a goal. */
  ticketId: Id | null
  goalId?: Id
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
  table_name:
    | 'tickets'
    | 'messages'
    | 'events'
    | 'goals'
    | 'milestones'
    | 'milestone_tickets'
    | RecordTable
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

// What connecting a computer writes about itself; a person's "run agents" toggle is not among them.
const CONNECT_EVENTS = new Set(['machine.registered', 'machine.token-issued', 'machine.blocked'])

const isMachineUpkeep = ({ table_name: table, new_row: row }: Change): boolean =>
  table === 'machines' || (table === 'events' && CONNECT_EVENTS.has(String(row.type)))

/** Row security hides a row from `FOR UPDATE` instead of raising. */
function lockable<T>(found: T | undefined): T {
  if (!found) {
    throw Object.assign(new Error('refused by row security'), { code: '42501' })
  }
  return found
}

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
  const [found] = await tx.query<{ row: Row }>(
    'SELECT to_jsonb(t) AS row FROM tickets t WHERE id = $1 FOR UPDATE',
    [ticketId]
  )
  // Missing too when central refused the ticket's creation.
  const current = lockable(found)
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

/** `current` is the only goal field that changes after creation. */
async function saveGoal(tx: Queryable, before: Row | null, after: Row): Promise<SyncConflict[]> {
  const goal = JSON.stringify(after)
  if (!before) {
    await tx.query(
      `INSERT INTO goals SELECT * FROM jsonb_populate_record(NULL::goals, $1)
       ON CONFLICT (id) DO NOTHING`,
      [goal]
    )
    return []
  }
  const goalId = String(after.id)
  const [found] = await tx.query<{ row: Row }>(
    'SELECT to_jsonb(g) AS row FROM goals g WHERE id = $1 FOR UPDATE',
    [goalId]
  )
  const { row } = lockable(found)
  const [kept, rejected] = [row.current, after.current]
  if (before.current === rejected || kept === rejected) {
    return []
  }
  if (kept !== before.current) {
    return [{ ticketId: null, goalId, field: 'current', kept, rejected }]
  }
  await tx.query('UPDATE goals SET current = $2 WHERE id = $1', [goalId, rejected])
  return []
}

async function addMilestone(tx: Queryable, milestone: Row): Promise<void> {
  // `position` is left out so the central database assigns it.
  await tx.query(
    `INSERT INTO milestones (id, goal_id, title)
     SELECT id, goal_id, title FROM jsonb_populate_record(NULL::milestones, $1)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(milestone)]
  )
}

async function linkTicket(tx: Queryable, before: Row | null, after: Row): Promise<SyncConflict[]> {
  const ticketId = String(after.ticket_id)
  const added = await tx.query(
    `INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ($1, $2)
     ON CONFLICT (ticket_id) DO NOTHING RETURNING ticket_id`,
    [ticketId, after.milestone_id]
  )
  if (added.length > 0) {
    return []
  }
  const [current] = await tx.query<{ milestone_id: string }>(
    'SELECT milestone_id FROM milestone_tickets WHERE ticket_id = $1 FOR UPDATE',
    [ticketId]
  )
  const [kept, rejected] = [lockable(current).milestone_id, after.milestone_id]
  if (before?.milestone_id === rejected || kept === rejected) {
    return []
  }
  if (kept !== before?.milestone_id) {
    return [{ ticketId, field: 'milestone_id', kept, rejected }]
  }
  await tx.query('UPDATE milestone_tickets SET milestone_id = $2 WHERE ticket_id = $1', [
    ticketId,
    rejected
  ])
  return []
}

/** Events keep their ids, but carry the number and version the central database holds. */
async function addEvent(tx: Queryable, event: Row): Promise<void> {
  const [added] = await tx.query<{ type: string; data: Row }>(
    `INSERT INTO events (id, ticket_id, author, type, data, created_at)
     SELECT e.id, e.ticket_id, e.author, e.type,
       CASE e.type
         WHEN 'ticket.created' THEN e.data || jsonb_build_object('number', t.number)
         WHEN 'ticket.updated' THEN e.data || jsonb_build_object('version', t.version)
         ELSE e.data
       END,
       e.created_at
     FROM jsonb_populate_record(NULL::events, $1) e LEFT JOIN tickets t ON t.id = e.ticket_id
     WHERE NOT EXISTS (SELECT 1 FROM events WHERE id = e.id)
     RETURNING type, data`,
    [JSON.stringify(event)]
  )
  // The machine row never carries the flag: only a new toggle may change the central one.
  if (added?.type === 'machine.run-agents') {
    await tx.query('UPDATE machines SET run_agents = $2 WHERE id = $1', [
      added.data.machineId,
      added.data.runAgents
    ])
  }
}

/** Null when central had already taken the change, so its outcome is unknown. */
async function apply(tx: Queryable, changes: Change[]): Promise<SyncConflict[] | null> {
  const [fresh] = await tx.query(
    'INSERT INTO applied_changes (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id',
    [changes[0].change_id]
  )
  if (!fresh) {
    return null
  }
  const [{ role }] = await tx.query<{ role: string | null }>('SELECT quibo_role() AS role')
  // A viewer may still heartbeat its own machine; everything else is refused as one change.
  if (role === 'viewer' && changes.some((change) => change.table_name !== 'machines')) {
    // Central has no machine for a viewer, so dropping its upkeep loses nothing worth reporting.
    return changes.every(isMachineUpkeep) ? [] : record(tx, ENGINE, await refusals(tx, changes))
  }
  return unlessRefused(
    tx,
    () => replay(tx, changes),
    async () => record(tx, ENGINE, await refusals(tx, changes))
  )
}

/** One conflict per refused row. Events only speak for a change that has no other row. */
async function refusals(tx: Queryable, changes: Change[]): Promise<SyncConflict[]> {
  const rows = changes.filter((change) => change.table_name !== 'events')
  const conflicts: SyncConflict[] = []
  for (const { table_name: table, new_row: after } of rows.length > 0 ? rows : changes) {
    // A ticket created offline does not exist on central, so its event cannot point at it.
    const [ticket] = await tx.query<{ id: Id }>('SELECT id FROM tickets WHERE id = $1', [
      table === 'tickets' ? after.id : after.ticket_id
    ])
    const goalId = table === 'goals' ? after.id : table === 'milestones' ? after.goal_id : null
    conflicts.push({
      ticketId: ticket?.id ?? null,
      ...(goalId ? { goalId: String(goalId) } : {}),
      field: table,
      kept: null,
      rejected: after
    })
  }
  return conflicts
}

async function replay(tx: Queryable, changes: Change[]): Promise<SyncConflict[]> {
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
      const add = () => addEvent(tx, { ...after, author })
      // A cloud runner may add its machine but not this history; do not lose the machine with it.
      await (after.type === 'machine.registered' || after.type === 'machine.token-issued'
        ? unlessRefused(tx, add, () => undefined)
        : add())
    } else if (table === 'goals') {
      conflicts.push(...(await saveGoal(tx, before, after)))
    } else if (table === 'milestones') {
      await addMilestone(tx, after)
    } else if (table === 'milestone_tickets') {
      conflicts.push(...(await linkTicket(tx, before, after)))
    } else if (table !== 'tickets') {
      conflicts.push(...(await pushRecord(tx, table, before, after)))
    } else if (before) {
      conflicts.push(...(await updateTicket(tx, before, after)))
    } else {
      await createTicket(tx, after)
    }
  }
  // Last, so the history reads edit first, then what happened to it.
  return record(tx, author, conflicts)
}

async function record(
  tx: Queryable,
  author: Actor,
  conflicts: SyncConflict[]
): Promise<SyncConflict[]> {
  // A goal is no ticket, so its event carries the goal id in `data`. A budget and the doctor's cap have neither.
  for (const { ticketId, ...data } of conflicts) {
    await tx.query(
      `INSERT INTO events (id, ticket_id, author, type, data)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        randomUUID(),
        ticketId,
        JSON.stringify(await signedAuthor(tx, author)),
        conflictType(ticketId, data),
        JSON.stringify(data)
      ]
    )
  }
  return conflicts
}

function conflictType(ticketId: Id | null, data: { goalId?: Id; field: string }): string {
  if (ticketId) {
    return 'ticket.conflict'
  }
  if (data.goalId) {
    return 'goal.conflict'
  }
  if (data.field === 'tickets' || data.field === 'messages' || data.field === 'events') {
    return 'ticket.conflict'
  }
  return data.field === 'doctor_settings' ? 'doctor.conflict' : 'budget.conflict'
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
    const found = await central.transaction((tx) => apply(tx, changes))
    conflicts.push(...(found ?? []))
    const refused = found?.length === 0 ? [] : await missingOnCentral(central, changes)
    await local.transaction(async (tx) => {
      await discard(tx, refused)
      await tx.query('DELETE FROM outbox WHERE change_id = $1', [changes[0].change_id])
    })
    pushed += 1
  }
}
