import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterEach, expect, it, vi } from 'vitest'
import { pushSchemaStatements } from './push-schema.js'
import { openPushDatabase } from './push-database.js'
import { durablePushTestDatabaseUrl, within } from '../delivery/durable-push-store.test-fixture.js'

const HEAD_INDEXES = ['push_batches_head', 'push_batches_ready']
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

// Its own database: a concurrent build waits for every older transaction in the same one.
async function previousSchema() {
  const admin = new pg.Client({ connectionString: durablePushTestDatabaseUrl })
  await admin.connect()
  const name = `online_${randomUUID().replaceAll('-', '')}`
  await admin.query(`CREATE DATABASE ${name}`)
  cleanups.push(async () => {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`)
    await admin.end()
  })
  const url = new URL(durablePushTestDatabaseUrl!)
  url.pathname = `/${name}`
  const connect = async (): Promise<pg.Client> => {
    const client = new pg.Client({ connectionString: url.toString() })
    client.on('error', () => undefined)
    await client.connect()
    cleanups.push(() => client.end().catch(() => undefined))
    return client
  }
  const client = await connect()
  for (const statement of pushSchemaStatements()) {
    await client.query(statement)
  }
  const boot = async (): Promise<void> =>
    (await openPushDatabase({ databaseUrl: url.toString(), dataDir: '' })).close()
  const validIndexes = async (): Promise<string[]> => {
    const { rows } = await client.query(
      `SELECT relname FROM pg_class JOIN pg_index ON indexrelid = pg_class.oid
      WHERE indisvalid AND relname = ANY($1) ORDER BY 1`,
      [HEAD_INDEXES]
    )
    return rows.map((row) => String(row.relname))
  }
  return { client, connect, boot, validIndexes }
}

const INSERT = `INSERT INTO push_delivery_batches(batch_id, host_fingerprint, registration_id, kind, payload_json, state, due_at, expires_at, lease_until, attempts, created_at)
  VALUES ($1, 'host', 'phone', 'alert', '{}', 'pending', 1, 2, 0, 0, 1)`

it.skipIf(!durablePushTestDatabaseUrl)(
  'builds the head indexes while an old transaction is open, without holding up writers',
  async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { client, connect, boot, validIndexes } = await previousSchema()
    const old = await connect()
    // Holds a snapshot but no lock on the queue table, as a long read elsewhere would.
    await old.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
    await old.query('SELECT 1 FROM push_events')
    const booting = boot()
    await vi.waitFor(async () => {
      const { rows } = await client.query('SELECT 1 FROM pg_stat_progress_create_index')
      expect(rows).toHaveLength(1)
    }, 10_000)
    // The old transaction stays open, so a writer the build held up would never finish.
    // Longer than the lock timeout that would otherwise have failed the build.
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    await within(client.query(INSERT, ['during']), 4_000)
    await old.query('COMMIT')
    await booting
    expect(await validIndexes()).toEqual(HEAD_INDEXES)
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'lets writers through between tries for the column lock',
  async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { client, connect, boot, validIndexes } = await previousSchema()
    const reader = await connect()
    await reader.query('BEGIN')
    await reader.query('SELECT 1 FROM push_delivery_batches')
    const booting = boot()
    const events = (): string[] => warn.mock.calls.map(([line]) => JSON.parse(String(line)).event)
    await vi.waitFor(
      () => expect(events()).toContain('orca_push_postgres_schema_online_column_retry'),
      10_000
    )
    await within(client.query(INSERT, ['during']), 2_000)
    await reader.query('COMMIT')
    await booting
    expect(await validIndexes()).toEqual(HEAD_INDEXES)
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'rebuilds an index an interrupted boot left invalid, once, across concurrent boots',
  async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { client, boot, validIndexes } = await previousSchema()
    await boot()
    await client.query(
      "UPDATE pg_index SET indisvalid = false WHERE indexrelid = 'push_batches_ready'::regclass"
    )
    expect(await validIndexes()).toEqual(['push_batches_head'])
    await Promise.all([boot(), boot(), boot()])
    expect(await validIndexes()).toEqual(HEAD_INDEXES)
  }
)

it.skipIf(!durablePushTestDatabaseUrl)(
  'takes no strong lock on the queue table once everything is in place',
  async () => {
    const { connect, boot } = await previousSchema()
    await boot()
    const reader = await connect()
    await reader.query('BEGIN')
    // Blocks ALTER TABLE, and nothing weaker.
    await reader.query('LOCK TABLE push_delivery_batches IN ACCESS SHARE MODE')
    await within(boot(), 5_000)
  }
)
