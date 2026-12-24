import { readdirSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Database, type Queryable } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { linkLocalDatabase, syncDatabases } from '../sync'
import { prepareCentralCopy } from './central-copy'

const MIGRATIONS = path.join(__dirname, '..', '..', 'migrations')
const LATEST = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql')).length

/** The database as the Quibo that shipped `version` left it. */
async function seedSchema(db: Database, version: number): Promise<void> {
  const files = (await readdir(MIGRATIONS)).filter((file) => file.endsWith('.sql')).sort()
  await db.transaction(async (tx) => {
    await tx.query(`CREATE TABLE schema_migrations (
      version integer PRIMARY KEY, name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`)
    for (const [index, name] of files.slice(0, version).entries()) {
      await tx.query(await readFile(path.join(MIGRATIONS, name), 'utf8'))
      await tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
        index + 1,
        name
      ])
    }
  })
}

const SYNTHETIC_DATA = `
  INSERT INTO members (id, name, role) VALUES ('m1', 'Ada Example', 'owner');
  INSERT INTO projects (id, name, folder) VALUES ('p1', 'Sample', '/tmp/sample');
  INSERT INTO workflows (name, steps) VALUES ('review', '[{"name":"check"}]');
  INSERT INTO tickets (id, project_id, title, body, status, workflow_name)
    VALUES ('t1', 'p1', 'First', 'Body', 'open', 'review'),
           ('t2', 'p1', 'Second', '', 'done', NULL);
  INSERT INTO messages (id, ticket_id, author_id, body) VALUES ('msg1', 't1', 'm1', 'Hello');
  INSERT INTO events (id, ticket_id, author, type, data) VALUES
    ('e1', 't1', '{"memberId":"m1"}', 'ticket.created', '{}'),
    ('e2', 't1', '{"memberId":"m1"}', 'message.added', '{"messageId":"msg1"}'),
    ('e3', 't2', '{"memberId":"m1"}', 'ticket.created', '{}');
  INSERT INTO machines (id, owner_id, name, kind) VALUES ('c1', 'm1', 'sample-box', 'computer');
  INSERT INTO budgets (scope_kind, scope_id, limit_amount) VALUES ('project', 'p1', 12.5);
  INSERT INTO spend (ticket_id, machine_id, amount) VALUES ('t2', 'c1', 1.25);
`

const TABLES = [
  'members',
  'projects',
  'workflows',
  'tickets',
  'messages',
  'events',
  'machines',
  'budgets',
  'spend'
]

async function snapshot(db: Queryable, tables = TABLES): Promise<Record<string, unknown[]>> {
  const found: Record<string, unknown[]> = {}
  for (const table of tables) {
    const rows = await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t ORDER BY 1`)
    found[table] = rows.map(({ row }) => row)
  }
  return found
}

/** Later schemas hold no ticket that was already there, make none internal and remove no computer. */
const asUpgraded = (before: Record<string, unknown[]>) => ({
  ...before,
  tickets: before.tickets.map((ticket) => ({
    ...(ticket as object),
    awaiting_launch: false,
    internal: false,
    assigned_to: null,
    group_id: null,
    external_id: null,
    external_key: null,
    held_by: null,
    external: null,
    external_text: null
  })),
  machines: before.machines.map((machine) =>
    Object.assign({}, machine, { removed_at: null, last_connected_at: null })
  )
})

describe.skipIf(!process.env[TEST_DSN_ENV])('upgrading a populated database', () => {
  const created: TemporaryDatabase[] = []

  async function database(version: number): Promise<TemporaryDatabase> {
    const temp = await createTemporaryDatabase()
    created.push(temp)
    if (version > 0) {
      await seedSchema(temp.db, version)
    }
    return temp
  }

  afterEach(async () => {
    await Promise.all(created.splice(0).map((temp) => temp.drop()))
  })

  it('keeps schema 1 data, and serves it to a new local copy', async () => {
    const old = await database(1)
    await old.db.query(SYNTHETIC_DATA)
    const before = await snapshot(old.db)

    await old.db.migrate()

    expect(await old.db.schemaVersion()).toBe(LATEST)
    expect(await snapshot(old.db)).toMatchObject(before)

    const local = await database(0)
    await local.db.migrate()
    await linkLocalDatabase(local.db, old.db)
    await syncDatabases(local.db, old.db)
    const shared = ['members', 'projects', 'workflows', 'tickets', 'messages']
    expect(await snapshot(local.db, shared)).toEqual(await snapshot(old.db, shared))
  })

  it('adds the session usage table to schema 34 without touching what is there', async () => {
    const old = await database(34)
    await old.db.query(SYNTHETIC_DATA)
    const before = await snapshot(old.db)

    await old.db.migrate()

    expect(await snapshot(old.db)).toEqual(asUpgraded(before))
    expect(await old.db.query('SELECT 1 FROM session_usage')).toEqual([])
  })

  it('adds ticket facts to schema 35, with nothing known about the tickets there', async () => {
    const old = await database(35)
    await old.db.query(SYNTHETIC_DATA)
    const before = await snapshot(old.db)

    await old.db.migrate()

    expect(await snapshot(old.db)).toEqual(asUpgraded(before))
    expect(await old.db.query('SELECT 1 FROM ticket_facts')).toEqual([])
  })

  it('upgrades a linked schema 5 pair at startup and delivers offline edits', async () => {
    const central = await database(5)
    const local = await database(5)
    await central.db.query(SYNTHETIC_DATA)
    await local.db.query(SYNTHETIC_DATA)
    const [org] = await central.db.query<{ id: string }>('SELECT id FROM database_identity')
    await local.db.query('INSERT INTO sync_state (org_id, position) VALUES ($1, 3)', [org.id])
    await local.db.query(`UPDATE tickets SET title = 'Edited offline' WHERE id = 't1'`)
    const before = await snapshot(central.db, ['members', 'messages', 'events', 'spend'])

    await local.db.migrate()
    await prepareCentralCopy(
      local.db,
      { dsn: local.dsn, host: '127.0.0.1', port: 0, runner: 'fake', options: {} },
      central.dsn
    )

    expect(await central.db.schemaVersion()).toBe(LATEST)
    expect(await local.db.schemaVersion()).toBe(LATEST)
    expect(await snapshot(central.db, ['members', 'messages'])).toMatchObject({
      members: before.members,
      messages: before.messages
    })
    expect((await snapshot(central.db, ['events'])).events).toEqual(
      expect.arrayContaining(before.events)
    )
    for (const db of [central.db, local.db]) {
      expect(await db.query('SELECT title FROM tickets ORDER BY id')).toEqual([
        { title: 'Edited offline' },
        { title: 'Second' }
      ])
    }
    expect(await local.db.query('SELECT 1 FROM outbox')).toEqual([])
  })
})
