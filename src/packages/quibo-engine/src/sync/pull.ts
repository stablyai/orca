import { randomUUID } from 'node:crypto'
import type { Actor, Database, Queryable } from '../contracts'
import { RECORD_TABLES, readRecords, writeRecords, type Records } from './pull-records'

const BATCH = 500

type Row = Record<string, unknown>
type EventCopy = Row & { id: string; sequence: number; ticket_id: string | null; data: Row }
type Batch = Records & {
  members: Row[]
  projects: Row[]
  workflows: Row[]
  definitions: Row[]
  autoStart: Row[]
  goals: Row[]
  milestones: Row[]
  milestoneTickets: Row[]
  tickets: Row[]
  messages: Row[]
  events: EventCopy[]
}

async function rows<T extends Row = Row>(
  db: Queryable,
  from: string,
  params?: unknown[]
): Promise<T[]> {
  const found = await db.query<{ row: T }>(`SELECT to_jsonb(t) AS row FROM ${from}`, params)
  return found.map(({ row }) => row)
}

async function read(central: Database, position: number): Promise<Batch> {
  return central.transaction(async (tx) => {
    // One snapshot, so the rows match the events.
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    const events = await rows<EventCopy>(
      tx,
      `events t WHERE sequence > $1 ORDER BY sequence LIMIT ${BATCH}`,
      [position]
    )
    return {
      events,
      members: await rows(tx, 'members t'),
      projects: await rows(tx, 'projects t'),
      workflows: await rows(tx, 'workflows t'),
      definitions: await rows(tx, 'definitions t'),
      autoStart: await rows(tx, 'auto_start_settings t'),
      goals: await rows(tx, 'goals t'),
      milestones: await rows(tx, 'milestones t'),
      milestoneTickets: await rows(tx, 'milestone_tickets t'),
      ...(await readRecords(
        tx,
        events.map((event) => event.ticket_id)
      )),
      tickets: await rows(tx, 'tickets t WHERE id = ANY($1) ORDER BY number', [
        events.map((event) => event.ticket_id)
      ]),
      messages: await rows(tx, 'messages t WHERE id = ANY($1)', [
        events.map((event) => event.data.messageId ?? null)
      ])
    }
  })
}

async function upsert(tx: Queryable, table: string, key: string, copies: Row[]): Promise<void> {
  if (copies.length === 0) {
    return
  }
  const columns = Object.keys(copies[0]).filter((column) => column !== key)
  await tx.query(
    `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1)
     ON CONFLICT (${key}) DO UPDATE SET
     ${columns.map((column) => `${column} = EXCLUDED.${column}`).join(', ')}`,
    [JSON.stringify(copies)]
  )
}

/** False when another sync of this database moved the position first. */
async function write(local: Database, position: number, batch: Batch): Promise<boolean> {
  return local.transaction(async (tx) => {
    await tx.query(`SELECT set_config('quibo.applying', 'on', true)`)
    // Waits out local edits in flight, so their outbox rows are visible below.
    // EXCLUSIVE also waits out rows locked for a later write, which would otherwise deadlock.
    await tx.query(
      `LOCK TABLE tickets, goals, milestone_tickets, ${RECORD_TABLES} IN EXCLUSIVE MODE`
    )
    const [state] = await tx.query<{ position: number }>(
      'SELECT position FROM sync_state FOR UPDATE'
    )
    if (state.position !== position) {
      return false
    }
    await upsert(tx, 'members', 'id', batch.members)
    await upsert(tx, 'projects', 'id', batch.projects)
    await upsert(tx, 'workflows', 'name', batch.workflows)
    await upsert(tx, 'definitions', 'kind, name', batch.definitions)
    await upsert(tx, 'auto_start_settings', 'singleton', batch.autoStart)
    // An unsent edit stays visible; pushing it makes an event that fetches the row again.
    const unsent = await tx.query<{ id: string }>(
      `SELECT new_row->>'id' AS id FROM outbox WHERE table_name IN ('tickets', 'goals')`
    )
    const pending = new Set(unsent.map((row) => row.id))
    await upsert(
      tx,
      'goals',
      'id',
      batch.goals.filter((goal) => !pending.has(String(goal.id)))
    )
    await upsert(tx, 'milestones', 'id', batch.milestones)
    await upsert(
      tx,
      'tickets',
      'id',
      batch.tickets.filter((ticket) => !pending.has(String(ticket.id)))
    )
    // A ticket in a later batch is linked when that batch arrives.
    await tx.query(
      `INSERT INTO milestone_tickets
       SELECT * FROM jsonb_populate_recordset(NULL::milestone_tickets, $1) l
       WHERE EXISTS (SELECT 1 FROM tickets WHERE id = l.ticket_id)
         AND NOT EXISTS (
           SELECT 1 FROM outbox
           WHERE table_name = 'milestone_tickets' AND new_row->>'ticket_id' = l.ticket_id
         )
       ON CONFLICT (ticket_id) DO UPDATE SET milestone_id = EXCLUDED.milestone_id`,
      [JSON.stringify(batch.milestoneTickets)]
    )
    await tx.query(
      `INSERT INTO messages SELECT * FROM jsonb_populate_recordset(NULL::messages, $1)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(batch.messages)]
    )
    await writeRecords(tx, batch)
    for (const event of batch.events) {
      await tx.query(
        `INSERT INTO events SELECT * FROM jsonb_populate_record(NULL::events, $1)
         ON CONFLICT (id) DO NOTHING`,
        [JSON.stringify(event)]
      )
      await tx.query(
        `INSERT INTO central_events (event_id, sequence) VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [event.id, event.sequence]
      )
    }
    const last = batch.events.at(-1)
    if (last) {
      await tx.query('UPDATE sync_state SET position = $1', [last.sequence])
    }
    return true
  })
}

/** Central may change "run agents" without this computer. A toggle still to be pushed wins. */
export async function pullRunAgents(local: Database, central: Database): Promise<void> {
  const flags = await central.query<{ id: string; run_agents: boolean }>(
    'SELECT id, run_agents FROM machines WHERE removed_at IS NULL'
  )
  // No table locks here: a claim holds its machine row while it waits for tickets.
  await local.transaction(async (tx) => {
    await tx.query(`SELECT set_config('quibo.applying', 'on', true)`)
    for (const { id, run_agents: runAgents } of flags) {
      // The row lock waits out a toggle in flight, so its outbox row is visible below.
      const [machine] = await tx.query<{ owner_id: string }>(
        'SELECT owner_id FROM machines WHERE id = $1 AND run_agents <> $2 AND removed_at IS NULL FOR UPDATE',
        [id, runAgents]
      )
      if (!machine) {
        continue
      }
      const unsent = await tx.query(
        `SELECT 1 FROM outbox WHERE table_name = 'events'
         AND new_row->>'type' = 'machine.run-agents' AND new_row->'data'->>'machineId' = $1`,
        [id]
      )
      if (unsent.length > 0) {
        continue
      }
      await tx.query('UPDATE machines SET run_agents = $2 WHERE id = $1', [id, runAgents])
      if (runAgents) {
        continue
      }
      // As in setRunAgents: agents could read the token. The local event gets a new one written.
      await tx.query('DELETE FROM machine_tokens WHERE machine_id = $1', [id])
      const author: Actor = {
        kind: 'engine',
        memberId: machine.owner_id,
        machineId: null,
        role: 'owner'
      }
      await tx.query(
        `INSERT INTO events (id, author, type, data, created_at)
         VALUES ($1, $2, 'machine.run-agents', $3, now())`,
        [randomUUID(), JSON.stringify(author), JSON.stringify({ machineId: id, runAgents })]
      )
    }
  })
}

/** Applies everything numbered after the stored position. Returns how many events. */
export async function pull(local: Database, central: Database): Promise<number> {
  let pulled = 0
  for (;;) {
    const [{ position }] = await local.query<{ position: number }>(
      'SELECT position FROM sync_state'
    )
    const batch = await read(central, position)
    if (await write(local, position, batch)) {
      pulled += batch.events.length
      if (batch.events.length < BATCH) {
        return pulled
      }
    }
  }
}
