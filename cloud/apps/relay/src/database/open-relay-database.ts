import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'
import { applyPostgresSchema } from '@orca-cloud/postgres-schema/apply-postgres-schema'
import type { RelayDatabase } from './database.js'
import { PostgresDatabase } from './postgres-database.js'
import {
  absorbPostgresIdleClientErrors,
  keepPostgresClientErrorsHandled,
  reportPostgresIdleSessionTimeoutOnce
} from './postgres-pool-listeners.js'
import {
  POSTGRES_LOCK_TIMEOUT_MS,
  relayPostgresReadTimeoutMarginMs,
  relayPostgresStatementTimeoutMs
} from './postgres-timeouts.js'
import { relayPostgresSchemaStatements, SCHEMA } from './schema/relay-schema.js'
import { SqliteDatabase } from './sqlite-database.js'

const SQLITE_BUSY_TIMEOUT_MS = 5_000
const SQLITE_PRAGMAS =
  'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 8388608; PRAGMA temp_store = MEMORY;'
const POSTGRES_KEEPALIVE_INITIAL_DELAY_MS = 10_000
const POSTGRES_CONNECTION_TIMEOUT_MS = 2_000
const POSTGRES_IDLE_TRANSACTION_TIMEOUT_MS = 5_000
const POSTGRES_IDLE_SESSION_TIMEOUT_MS = 30_000

async function applySchema(database: RelayDatabase): Promise<void> {
  for (const statement of SCHEMA.split(';')) {
    if (statement.trim()) {
      await database.query(statement)
    }
  }
  for (const [table, column, definition] of [
    ['relay_control_capabilities', 'idle_regional_rehome', 'BIGINT NOT NULL DEFAULT 0'],
    ['relay_region_rehome_attempts', 'source_generation', 'BIGINT NOT NULL DEFAULT 0'],
    ['relay_cell_connection_limits', 'reported_hard_cap', 'BIGINT']
  ]) {
    const columns = await database.query('SELECT name FROM pragma_table_info(?)', [table])
    if (!columns.some((existing) => existing.name === column)) {
      await database.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
    }
  }
}

// DDL can exceed request deadlines; use a separate untimed schema connection and close it before serving or every startup repeats the same failure.
async function applySchemaOnUntimedPool(
  databaseUrl: string,
  applicationName: string | undefined
): Promise<void> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 1,
    application_name: applicationName ? `${applicationName}/schema` : undefined,
    connectionTimeoutMillis: POSTGRES_CONNECTION_TIMEOUT_MS,
    statement_timeout: 0,
    // Kept: a DDL blocked behind another director's ACCESS EXCLUSIVE lock must
    // yield to the bounded schema retry instead of holding the connection.
    lock_timeout: POSTGRES_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: POSTGRES_IDLE_TRANSACTION_TIMEOUT_MS
  })
  absorbPostgresIdleClientErrors(pool)
  keepPostgresClientErrorsHandled(pool)
  const database = new PostgresDatabase(pool)
  try {
    await applyPostgresSchema(
      relayPostgresSchemaStatements(),
      async (statement) => await database.query(statement),
      // IF NOT EXISTS takes table locks before checking existence; catalog reads skip migrated objects without queueing writers behind boot DDL.
      { catalogQuery: async (sql, params) => await database.query(sql, params) }
    )
  } finally {
    await database.close().catch(() => undefined)
  }
}

async function backfillRelayCellRegions(database: RelayDatabase): Promise<void> {
  await database.query(
    `INSERT INTO relay_cell_regions (cell_id, region)
     SELECT cell_id, 'us-central1' FROM relay_cells WHERE true
     ON CONFLICT (cell_id) DO NOTHING`
  )
}

export type RelayDatabaseOpenInput = {
  databaseUrl?: string
  dataDir: string
  poolMax?: number
  applicationName?: string
  statementTimeoutMs?: number
  readTimeoutMarginMs?: number
  // Read per query, so a cell's switch moves the margin without a restart.
  readTimeoutMarginOverrideMs?: () => number | undefined
  // Directors own schema; cells skip boot DB access, listen through outages and stay unready until the first successful query.
  appliesPostgresSchema?: boolean
  // Directors only: on cells, lock waits and batch flushes could trip the tail rule, and cells have not shown this stall.
  retiresSlowConnections?: boolean
}

export async function openRelayDatabase(input: RelayDatabaseOpenInput): Promise<RelayDatabase> {
  let database: RelayDatabase
  const appliesPostgresSchema = input.appliesPostgresSchema !== false
  if (input.databaseUrl) {
    if (appliesPostgresSchema) {
      await applySchemaOnUntimedPool(input.databaseUrl, input.applicationName)
    }
    const statementTimeoutMs = input.statementTimeoutMs ?? relayPostgresStatementTimeoutMs()
    const pool = new pg.Pool({
      connectionString: input.databaseUrl,
      max: input.poolMax ?? 10,
      application_name: input.applicationName,
      connectionTimeoutMillis: POSTGRES_CONNECTION_TIMEOUT_MS,
      statement_timeout: statementTimeoutMs,
      // The server answers every statement within statement_timeout, as 57014 at worst, so
      // this fires only on a lost reply, or a database or event-loop stall past the margin.
      query_timeout:
        statementTimeoutMs + (input.readTimeoutMarginMs ?? relayPostgresReadTimeoutMarginMs()),
      lock_timeout: POSTGRES_LOCK_TIMEOUT_MS,
      idle_in_transaction_session_timeout: POSTGRES_IDLE_TRANSACTION_TIMEOUT_MS,
      // Bounds a backend whose client was destroyed outside a transaction (after a lost
      // reply on an autocommit write or COMMIT). pg-pool closes healthy idle clients at 10 s.
      options: `-c idle_session_timeout=${POSTGRES_IDLE_SESSION_TIMEOUT_MS}`,
      keepAlive: true,
      keepAliveInitialDelayMillis: POSTGRES_KEEPALIVE_INITIAL_DELAY_MS
    })
    absorbPostgresIdleClientErrors(pool)
    keepPostgresClientErrorsHandled(pool)
    reportPostgresIdleSessionTimeoutOnce(pool)
    const override = input.readTimeoutMarginOverrideMs
    database = new PostgresDatabase(
      pool,
      override
        ? () => {
            const marginMs = override()
            return marginMs === undefined ? undefined : statementTimeoutMs + marginMs
          }
        : undefined,
      { retiresSlowConnections: input.retiresSlowConnections === true }
    )
  } else {
    mkdirSync(input.dataDir, { recursive: true })
    const sqlite = new DatabaseSync(join(input.dataDir, 'orca-relay.sqlite'), {
      timeout: SQLITE_BUSY_TIMEOUT_MS
    })
    sqlite.exec(SQLITE_PRAGMAS)
    database = new SqliteDatabase(sqlite)
  }
  try {
    if (!input.databaseUrl) {
      await applySchema(database)
    }
    if (!input.databaseUrl || appliesPostgresSchema) {
      await backfillRelayCellRegions(database)
    }
    return database
  } catch (error) {
    await database.close().catch(() => undefined)
    throw error
  }
}

export async function openInMemoryRelayDatabase(): Promise<RelayDatabase> {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON;')
  const database = new SqliteDatabase(sqlite)
  await applySchema(database)
  await backfillRelayCellRegions(database)
  return database
}
