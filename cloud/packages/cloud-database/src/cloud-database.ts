import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import pg from 'pg'
import { parseIntoClientConfig } from 'pg-connection-string'
import {
  applyOnlineSchema,
  applyPostgresSchema,
  schemaLockTarget
} from '@orca-cloud/postgres-schema'
import { PreparedStatements } from './prepared-statements.js'
import { applyOwnedPostgresSchema } from './schema-migration-owner.js'

const POSTGRES_LOCK_TIMEOUT_MS = 1_000
const POSTGRES_CONNECTION_TIMEOUT_MS = 2_000
// Connector tolerates brief Cloud SQL stalls without dropping requests at the 2 s default.
const POSTGRES_CONNECTOR_CONNECTION_TIMEOUT_MS = 10_000
const POSTGRES_STATEMENT_TIMEOUT_MS = 5_000
const POSTGRES_QUERY_TIMEOUT_MS = POSTGRES_STATEMENT_TIMEOUT_MS + 5_000
const POSTGRES_IDLE_TRANSACTION_TIMEOUT_MS = 5_000
const POSTGRES_IDLE_SESSION_TIMEOUT_MS = 60_000
const POSTGRES_KEEPALIVE_INITIAL_DELAY_MS = 10_000
const POSTGRES_TRANSACTION_ATTEMPTS = 3
const PREPARED_REPORT_INTERVAL_MS = 60_000
const POSTGRES_RETRY_MAX_DELAY_MS = 25
const SQLITE_BUSY_TIMEOUT_MS = 5_000
const SQLITE_STATEMENT_CACHE_MAX = 256
const SQLITE_PRAGMAS =
  'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 8388608; PRAGMA temp_store = MEMORY;'

type CloseableStatementSync = StatementSync & { close?: () => void }

// Skip DDL/PRAGMA statements from cache so schema changes never hold stale prepared handles.
function isCacheableSqliteSql(sql: string): boolean {
  return !/^\s*(create|alter|drop|pragma|begin|commit|rollback|vacuum)\b/i.test(sql)
}

class SqliteStatementCache {
  private readonly cache = new Map<string, CloseableStatementSync>()

  constructor(private readonly database: DatabaseSync) {}

  prepare(sql: string): { statement: CloseableStatementSync; cached: boolean } {
    if (!isCacheableSqliteSql(sql)) {
      return { statement: this.database.prepare(sql) as CloseableStatementSync, cached: false }
    }
    const existing = this.cache.get(sql)
    if (existing) {
      this.cache.delete(sql)
      this.cache.set(sql, existing)
      return { statement: existing, cached: true }
    }
    const statement = this.database.prepare(sql) as CloseableStatementSync
    this.cache.set(sql, statement)
    if (this.cache.size > SQLITE_STATEMENT_CACHE_MAX) {
      const oldestKey = this.cache.keys().next().value
      if (oldestKey !== undefined) {
        const evicted = this.cache.get(oldestKey)
        this.cache.delete(oldestKey)
        evicted?.close?.()
      }
    }
    return { statement, cached: true }
  }

  clear(): void {
    for (const statement of this.cache.values()) {
      statement.close?.()
    }
    this.cache.clear()
  }
}

export type SqlRow = Record<string, unknown>

export type CloudDatabase = {
  readonly dialect: 'sqlite' | 'postgres'
  query(sql: string, params?: unknown[]): Promise<SqlRow[]>
  transaction<T>(operation: (transaction: CloudDatabase) => Promise<T>): Promise<T>
  // Serializes every transaction that reads then writes the same identity's
  // quota rows. Must be called inside a transaction; it releases at commit.
  lockQuotaScope(key: string): Promise<void>
  // Non-blocking variant: false means another transaction holds the scope.
  tryLockScope(key: string): Promise<boolean>
  // Shared try-lock: holders of one key coexist, and an exclusive holder excludes them all.
  tryLockSharedScope(key: string): Promise<boolean>
  // Runs fn after this transaction commits; never on rollback, and a retried attempt drops the
  // earlier attempt's. A nested transaction joins the outer one. Throws outside a transaction.
  // A throwing fn is logged and ignored: the commit stands.
  afterCommit(fn: () => void): void
  close(): Promise<void>
}

// One transaction attempt's afterCommit callbacks.
class AfterCommitQueue {
  private callbacks: (() => void)[] | null = []

  add(fn: () => void): void {
    if (!this.callbacks) {
      throw new Error('after_commit_requires_open_transaction')
    }
    this.callbacks.push(fn)
  }

  discard(): void {
    this.callbacks = null
  }

  run(): void {
    const callbacks = this.callbacks ?? []
    this.callbacks = null
    for (const fn of callbacks) {
      try {
        const result: unknown = fn()
        if (result instanceof Promise) {
          result.catch(logAfterCommitFailure)
        }
      } catch (error) {
        logAfterCommitFailure(error)
      }
    }
  }
}

function logAfterCommitFailure(error: unknown): void {
  console.warn(
    JSON.stringify({
      event: 'orca_cloud_database_after_commit_failed',
      error: error instanceof Error ? error.name : typeof error
    })
  )
}

function postgresSql(sql: string): string {
  let index = 0
  return sql.replace(/\?/g, () => `$${++index}`)
}

function returnsRows(sql: string): boolean {
  return /^\s*(select|with)/i.test(sql) || /returning/i.test(sql)
}

async function runPostgres(
  client: pg.ClientBase,
  prepared: PreparedStatements | undefined,
  sql: string,
  params: unknown[]
): Promise<SqlRow[]> {
  const text = postgresSql(sql)
  const name = prepared?.nameFor(text, params)
  try {
    const result = await (name === undefined
      ? client.query(text, params)
      : client.query({ name, text, values: params }))
    return returnsRows(sql) ? (result.rows as SqlRow[]) : [{ changes: result.rowCount ?? 0 }]
  } catch (error) {
    prepared?.noteFailure(text, name, error)
    throw error
  }
}

class SqliteTransaction implements CloudDatabase {
  readonly dialect = 'sqlite' as const

  constructor(
    protected readonly database: DatabaseSync,
    protected readonly statements: SqliteStatementCache,
    private readonly afterCommitQueue?: AfterCommitQueue
  ) {}

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    const { statement, cached } = this.statements.prepare(sql)
    const bound = params.map((value) => (value === undefined ? null : value)) as never[]
    try {
      if (returnsRows(sql)) {
        return statement.all(...bound) as SqlRow[]
      }
      const result = statement.run(...bound)
      return [{ changes: Number(result.changes) }]
    } finally {
      if (!cached) {
        statement.close?.()
      }
    }
  }

  async transaction<T>(operation: (transaction: CloudDatabase) => Promise<T>): Promise<T> {
    return await operation(this)
  }

  // BEGIN IMMEDIATE already holds SQLite’s single writer lock.
  async lockQuotaScope(): Promise<void> {}

  async tryLockScope(): Promise<boolean> {
    return true
  }

  async tryLockSharedScope(): Promise<boolean> {
    return true
  }

  afterCommit(fn: () => void): void {
    if (!this.afterCommitQueue) {
      throw new Error('after_commit_requires_transaction')
    }
    this.afterCommitQueue.add(fn)
  }

  async close(): Promise<void> {}
}

class SqliteDatabase extends SqliteTransaction {
  // Serialize callers: synchronous node:sqlite has no nested transactions, so overlapping queries/BEGIN would interleave.
  private tail: Promise<void> = Promise.resolve()

  constructor(database: DatabaseSync) {
    super(database, new SqliteStatementCache(database))
  }

  override async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise((resolve) => (release = resolve))
    await previous
    try {
      return await super.query(sql, params)
    } finally {
      release()
    }
  }

  override async transaction<T>(operation: (transaction: CloudDatabase) => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise((resolve) => (release = resolve))
    await previous
    const afterCommit = new AfterCommitQueue()
    let result: T
    try {
      this.database.exec('BEGIN IMMEDIATE')
      const transaction = new SqliteTransaction(this.database, this.statements, afterCommit)
      try {
        result = await operation(transaction)
        this.database.exec('COMMIT')
      } catch (error) {
        afterCommit.discard()
        if (this.database.isTransaction) {
          this.database.exec('ROLLBACK')
        }
        throw error
      }
    } finally {
      release()
    }
    afterCommit.run()
    return result
  }

  override async close(): Promise<void> {
    await this.tail
    this.statements.clear()
    this.database.close()
  }
}

class PostgresTransaction implements CloudDatabase {
  readonly dialect = 'postgres' as const
  // Lost replies leave pg's active query running; queued COMMIT could commit timed-out work.
  private lostReply: Error | undefined
  private suspectPlan: Error | undefined

  constructor(
    private readonly client: pg.ClientBase,
    private readonly afterCommitQueue?: AfterCommitQueue,
    private readonly prepared?: PreparedStatements
  ) {}

  get poisonedBy(): Error | undefined {
    return this.lostReply
  }

  // The prepared statement whose failure aborted this transaction, and which a table change may have
  // broken: worth one unprepared run. None once a savepoint took the failure back.
  get suspectedPlan(): Error | undefined {
    return this.suspectPlan
  }

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    if (this.lostReply) {
      throw this.lostReply
    }
    try {
      const rows = await runPostgres(this.client, this.prepared, sql, params)
      if (this.suspectPlan && /^\s*rollback\s+to\b/i.test(sql)) {
        this.prepared?.recovered(this.suspectPlan)
        this.suspectPlan = undefined
      }
      return rows
    } catch (error) {
      if (isPostgresReadTimeout(error)) {
        this.lostReply ??= error
      }
      if (this.prepared?.isSuspect(error)) {
        this.suspectPlan ??= error
      }
      throw error
    }
  }

  async transaction<T>(operation: (transaction: CloudDatabase) => Promise<T>): Promise<T> {
    return await operation(this)
  }

  // READ COMMITTED lets a concurrent count-then-insert read the same
  // under-quota total, so the identity is serialized for the whole transaction.
  async lockQuotaScope(key: string): Promise<void> {
    await this.query('SELECT pg_advisory_xact_lock(hashtext(?::text))', [key])
  }

  async tryLockScope(key: string): Promise<boolean> {
    const [row] = await this.query(
      'SELECT pg_try_advisory_xact_lock(hashtext(?::text)) AS locked',
      [key]
    )
    return row?.locked === true
  }

  async tryLockSharedScope(key: string): Promise<boolean> {
    const [row] = await this.query(
      'SELECT pg_try_advisory_xact_lock_shared(hashtext(?::text)) AS locked',
      [key]
    )
    return row?.locked === true
  }

  afterCommit(fn: () => void): void {
    if (!this.afterCommitQueue) {
      throw new Error('after_commit_requires_transaction')
    }
    this.afterCommitQueue.add(fn)
  }

  async close(): Promise<void> {}
}

// One transaction on a caller's own connection, such as the one holding a session lock.
// onDestroyRequired must close the connection: its transaction may still be open, and the next
// COMMIT there would commit it.
export async function runClientTransaction<T>(
  client: pg.ClientBase,
  operation: (transaction: CloudDatabase) => Promise<T>,
  onDestroyRequired: (error: Error) => void,
  prepared?: PreparedStatements
): Promise<T> {
  const afterCommit = new AfterCommitQueue()
  const transaction = new PostgresTransaction(client, afterCommit, prepared)
  let result: T
  try {
    await client.query('BEGIN')
    result = await operation(transaction)
    // Even if the callback caught a read timeout, COMMIT must not run behind an uncertain query.
    if (transaction.poisonedBy) {
      throw transaction.poisonedBy
    }
    // Caught without a savepoint: the transaction is aborted, and its COMMIT would only roll it back.
    if (transaction.suspectedPlan) {
      throw transaction.suspectedPlan
    }
    // COMMIT of an aborted transaction (a caught SQL error) rolls back and reports ROLLBACK.
    const commit = await client.query('COMMIT')
    if (commit.command !== 'COMMIT') {
      afterCommit.discard()
    }
  } catch (error) {
    afterCommit.discard()
    const poison =
      transaction.poisonedBy ??
      (shouldDestroyPostgresClient(error) ? toReleaseDestroyError(error) : undefined)
    if (poison) {
      onDestroyRequired(poison)
    } else {
      await client.query('ROLLBACK').catch((rollbackError: unknown) => {
        onDestroyRequired(toReleaseDestroyError(rollbackError))
      })
    }
    // Over an error the callback made of it, which wouldn't show what failed.
    throw (poison ? undefined : transaction.suspectedPlan) ?? error
  }
  afterCommit.run()
  return result
}

function isPostgresReadTimeout(error: unknown): error is Error {
  return error instanceof Error && error.message.startsWith('Query read timeout')
}

// pg may keep broken or timed-out sessions marked queryable until socket end; destroy on release so the pool never reuses them.
const POSTGRES_SESSION_ENDING_CODES = new Set(['57P01', '57P02', '57P03', '57P04', '57P05', '25P03'])
function shouldDestroyPostgresClient(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  const code = 'code' in error ? String(error.code) : ''
  if (POSTGRES_SESSION_ENDING_CODES.has(code) || code.startsWith('08')) {
    return true
  }
  if (!(error instanceof Error)) {
    return false
  }
  return error.message.startsWith('Connection terminated') || isPostgresReadTimeout(error)
}

function toReleaseDestroyError(error: unknown): Error {
  return error instanceof Error ? error : new Error('postgres_client_unusable')
}

function retryablePostgresTransactionError(error: unknown): boolean {
  const code = String((error as { code?: unknown }).code)
  // 57014 statement timeout aborts transactions like lock timeout; use the same bounded retry.
  return code === '40P01' || code === '40001' || code === '55P03' || code === '57014'
}

async function waitForPostgresRetry(): Promise<void> {
  const delayMs = Math.floor(Math.random() * (POSTGRES_RETRY_MAX_DELAY_MS + 1))
  await new Promise((resolve) => setTimeout(resolve, delayMs))
}

class PostgresDatabase implements CloudDatabase {
  readonly dialect = 'postgres' as const
  private readonly reporting: NodeJS.Timeout | undefined

  constructor(
    private readonly pool: pg.Pool,
    private readonly service: string,
    private readonly prepared?: PreparedStatements
  ) {
    if (prepared) {
      this.reporting = setInterval(() => {
        console.info(
          JSON.stringify({ event: `orca_${service}_prepared_statements`, ...prepared.report() })
        )
      }, PREPARED_REPORT_INTERVAL_MS).unref()
    }
  }

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    const client = await this.pool.connect()
    let destroyError: Error | undefined
    try {
      return await runPostgres(client, this.prepared, sql, params).catch(async (error: unknown) => {
        if (!this.prepared?.isSuspect(error)) {
          throw error
        }
        this.prepared.countRerun()
        const rows = await runPostgres(client, undefined, sql, params)
        this.prepared.retire(error)
        return rows
      })
    } catch (error) {
      if (shouldDestroyPostgresClient(error)) {
        destroyError = toReleaseDestroyError(error)
      }
      throw error
    } finally {
      client.release(destroyError)
    }
  }

  async transaction<T>(operation: (transaction: CloudDatabase) => Promise<T>): Promise<T> {
    // Set by the one attempt a table change may have broken. All the later ones run unprepared, since
    // the change may have broken several statements.
    let suspectedPlan: Error | undefined
    for (let attempt = 1; attempt <= POSTGRES_TRANSACTION_ATTEMPTS; attempt++) {
      const client = await this.pool.connect()
      let destroyError: Error | undefined
      try {
        const result = await runClientTransaction(
          client,
          operation,
          (destroyReason) => {
            destroyError ??= destroyReason
          },
          suspectedPlan ? undefined : this.prepared
        )
        if (suspectedPlan) {
          this.prepared?.retire(suspectedPlan)
        }
        return result
      } catch (error) {
        if (shouldDestroyPostgresClient(error)) {
          destroyError ??= toReleaseDestroyError(error)
        }
        if (!suspectedPlan && this.prepared?.isSuspect(error)) {
          suspectedPlan = error
          this.prepared.countRerun()
          attempt--
          continue
        }
        if (
          !retryablePostgresTransactionError(error) ||
          attempt === POSTGRES_TRANSACTION_ATTEMPTS
        ) {
          throw error
        }
        console.warn(
          JSON.stringify({
            event: `orca_${this.service}_postgres_transaction_retry`,
            code: String((error as { code?: unknown }).code),
            attempt
          })
        )
      } finally {
        client.release(destroyError)
      }
      // A PostgreSQL transaction is unusable after an abort, so retry all work
      // on a fresh pooled client with a small full-jitter delay.
      await waitForPostgresRetry()
    }
    throw new Error('postgres_transaction_retry_exhausted')
  }

  // Outside an explicit transaction, implicit commit releases the advisory lock before any protected read.
  async lockQuotaScope(): Promise<void> {
    throw new Error('lock_quota_scope_requires_transaction')
  }

  async tryLockScope(): Promise<boolean> {
    throw new Error('lock_quota_scope_requires_transaction')
  }

  async tryLockSharedScope(): Promise<boolean> {
    throw new Error('lock_quota_scope_requires_transaction')
  }

  afterCommit(): void {
    throw new Error('after_commit_requires_transaction')
  }

  async close(): Promise<void> {
    clearInterval(this.reporting)
    await this.pool.end()
  }
}

// SQLite has no ADD COLUMN IF NOT EXISTS or DROP COLUMN IF EXISTS: run each plain, only while the
// column is missing or present.
async function applySchema(database: CloudDatabase, statements: string[]): Promise<void> {
  for (const statement of statements) {
    const target = schemaLockTarget(statement)
    if (target?.kind !== 'column') {
      await database.query(statement)
      continue
    }
    // SQLite names: quotes stripped, compared without case.
    const [present] = await database.query(
      'SELECT 1 FROM pragma_table_info(?) WHERE lower(name) = lower(?)',
      [target.table.replace(/^"|"$/g, ''), target.name.replace(/^"|"$/g, '')]
    )
    if (Boolean(present) === (target.skipWhen === 'absent')) {
      await database.query(
        statement
          .replace(/\bADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\b/i, 'ADD COLUMN')
          .replace(/\bDROP\s+COLUMN\s+IF\s+EXISTS\b/i, 'DROP COLUMN')
      )
    }
  }
}

// DDL may outlast request statement_timeout; apply once on a separate untimed connection, closed before serving, or every startup repeats the failure.
async function applySchemaOnUntimedPool(
  databaseUrl: string,
  input: OpenCloudDatabaseInput
): Promise<void> {
  const {
    applicationName,
    service,
    schemaStatements,
    migrationOwner,
    onlineSchemaStatements = []
  } = input
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 1,
    application_name: applicationName ? `${applicationName}/schema` : undefined,
    connectionTimeoutMillis: resolvePostgresConnectionTimeoutMs(input),
    statement_timeout: 0,
    lock_timeout: POSTGRES_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: POSTGRES_IDLE_TRANSACTION_TIMEOUT_MS
  })
  absorbPostgresClientErrors(pool, service)
  const database = new PostgresDatabase(pool, service)
  try {
    if (!migrationOwner) {
      await applyPostgresSchema(schemaStatements, (statement) => database.query(statement), {
        eventPrefix: `orca_${service}_postgres_schema`,
        // No catalog pre-check: lock timeout cannot prove DDL already exists, so retain bounded retry.
        retryLockTimeout: true
      })
    } else {
      const client = await pool.connect()
      let destroyError: Error | undefined
      try {
        await applyOwnedPostgresSchema({
          session: new PostgresTransaction(client),
          transaction: (operation) =>
            runClientTransaction(client, operation, (destroyReason) => {
              destroyError ??= destroyReason
            }),
          service,
          schemaStatements,
          lockTimeoutMs: POSTGRES_LOCK_TIMEOUT_MS,
          ...migrationOwner
        })
      } finally {
        client.release(destroyError)
      }
    }
    if (onlineSchemaStatements.length > 0) {
      await applyOnlineSchema(
        onlineSchemaStatements,
        (sql, params) => database.query(sql, params),
        { eventPrefix: `orca_${service}_postgres_schema` }
      )
    }
  } finally {
    await database.close().catch(() => undefined)
  }
}

export function absorbPostgresClientErrors(pool: Pick<pg.Pool, 'on'>, service: string): void {
  pool.on('error', () => {
    // Handle idle pg errors after the pool removes failed clients; otherwise transient SQL faults crash-loop the service.
    console.warn(`[orca-${service}] idle PostgreSQL client failed`)
  })
  // The pool's own listener is off while a client is checked out, so a session Postgres ends mid-use
  // (an idle-in-transaction timeout, a proxy reset) would throw an unhandled 'error' and kill the
  // process. Each client listens from its first connect; the failed client is then unqueryable, and
  // its release destroys it.
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      // Past the handshake, so its error carries no connection string.
      console.warn(
        `[orca-${service}] PostgreSQL client failed: ${String((error as { code?: unknown }).code)} ${error.message}`
      )
    })
  })
}

export type OpenCloudDatabaseInput = {
  // Names the SQLite file and every log event, e.g. 'push' -> orca-push.sqlite, orca_push_postgres_*.
  service: string
  schemaStatements: string[]
  // PostgreSQL only, after schemaStatements: nullable columns, and indexes built CONCURRENTLY.
  onlineSchemaStatements?: string[]
  databaseUrl?: string
  dataDir: string
  poolMax?: number
  connectionTimeoutMs?: number
  applicationName?: string
  readOnly?: boolean
  // Postgres only, off by default: a statement that keeps coming back is planned once per connection
  // instead of on every run. Each connection then keeps those plans in the server's memory.
  prepareStatements?: boolean
  // With prepareStatements: true for a Postgres text that must be planned with its values every time,
  // since the plan that suits any value suits some of them badly.
  plannedWithValues?: (text: string) => boolean
  // Postgres only: boots take turns under one migration lock; each runs beforeSchema, skips DDL the
  // catalog already has, and runs each data statement once per database.
  migrationOwner?: { beforeSchema?: (transaction: CloudDatabase) => Promise<void> }
}

function resolvePostgresConnectionTimeoutMs(
  input: Pick<OpenCloudDatabaseInput, 'service' | 'connectionTimeoutMs'>
): number {
  return (
    input.connectionTimeoutMs ??
    (input.service === 'connector'
      ? POSTGRES_CONNECTOR_CONNECTION_TIMEOUT_MS
      : POSTGRES_CONNECTION_TIMEOUT_MS)
  )
}

export function postgresPoolConfig(
  input: Pick<
    OpenCloudDatabaseInput,
    'service' | 'poolMax' | 'connectionTimeoutMs' | 'applicationName' | 'readOnly'
  > & { databaseUrl: string }
): pg.PoolConfig {
  const connection: pg.ClientConfig = parseIntoClientConfig(input.databaseUrl)
  // Avoid letting pg reparse connectionString and overwrite appended session options.
  delete connection.connectionString
  const idleSessionOption = `-c idle_session_timeout=${POSTGRES_IDLE_SESSION_TIMEOUT_MS}`
  const extraOptions = input.readOnly
    ? `-c default_transaction_read_only=on ${idleSessionOption}`
    : idleSessionOption
  connection.options = `${connection.options ?? ''} ${extraOptions}`.trim()
  return {
    ...connection,
    max: input.poolMax ?? 10,
    application_name: input.applicationName,
    connectionTimeoutMillis: resolvePostgresConnectionTimeoutMs(input),
    statement_timeout: POSTGRES_STATEMENT_TIMEOUT_MS,
    query_timeout: POSTGRES_QUERY_TIMEOUT_MS,
    lock_timeout: POSTGRES_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: POSTGRES_IDLE_TRANSACTION_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: POSTGRES_KEEPALIVE_INITIAL_DELAY_MS
  }
}

export async function openCloudDatabase(input: OpenCloudDatabaseInput): Promise<CloudDatabase> {
  let database: CloudDatabase
  if (input.databaseUrl) {
    if (!input.readOnly) {
      await applySchemaOnUntimedPool(input.databaseUrl, input)
    }
    const pool = new pg.Pool(postgresPoolConfig({ ...input, databaseUrl: input.databaseUrl }))
    absorbPostgresClientErrors(pool, input.service)
    database = new PostgresDatabase(
      pool,
      input.service,
      input.prepareStatements ? new PreparedStatements(input.plannedWithValues) : undefined
    )
  } else {
    mkdirSync(input.dataDir, { recursive: true })
    const sqlite = new DatabaseSync(join(input.dataDir, `orca-${input.service}.sqlite`), {
      readOnly: input.readOnly ?? false,
      timeout: SQLITE_BUSY_TIMEOUT_MS
    })
    if (!input.readOnly) {
      sqlite.exec(SQLITE_PRAGMAS)
    }
    database = new SqliteDatabase(sqlite)
  }
  if (database.dialect === 'postgres' || input.readOnly) {
    return database
  }
  try {
    await applySchema(database, input.schemaStatements)
    return database
  } catch (error) {
    await database.close().catch(() => undefined)
    throw error
  }
}

export async function openInMemoryCloudDatabase(
  schemaStatements: string[]
): Promise<CloudDatabase> {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('PRAGMA foreign_keys = ON;')
  const database = new SqliteDatabase(sqlite)
  await applySchema(database, schemaStatements)
  return database
}
