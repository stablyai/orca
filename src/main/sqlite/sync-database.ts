import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import type { backup, BackupOptions, DatabaseSync, SQLInputValue } from 'node:sqlite'
import { hasNodeSqliteReaderApi } from './node-sqlite-reader-api'
import { classifySqliteReadFailure } from './sqlite-read-failure'
import { NodeSqliteStatement } from './node-sqlite-statement'
import type { SqliteStatement } from './sqlite-statement'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'

type SqlitePath = ConstructorParameters<typeof DatabaseSync>[0]

type SyncDatabaseOptions = {
  readonly?: boolean
  foreignReadOnly?: boolean
  readBigInts?: boolean
  fileMustExist?: boolean
  timeout?: number
}

type PragmaOptions = {
  simple?: boolean
}

export type { SqliteStatement } from './sqlite-statement'

// Dynamic IN arity creates unique SQL strings; bound the statement cache.
const STATEMENT_CACHE_LIMIT = 256
const AGGREGATE_STAR = /\(\s*\*\s*\)/g
const PRAGMA_STATEMENT = /^\s*PRAGMA\b/i
const SHRINK_MEMORY_PRAGMA = /^\s*shrink_memory\b/i
const CACHEABLE_READ_ONLY_PRAGMA =
  /^\s*PRAGMA\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:data_version|schema_version|user_version|freelist_count|page_count|journal_mode)\s*;?\s*$/i
const SCHEMA_CHANGING_SQL = /\b(?:ALTER|CREATE|DROP|REINDEX|VACUUM|ATTACH|DETACH)\b/i

// Reused wildcard rows can retain stale column names after DDL; mutating PRAGMAs are one-shot.
function isStatementCacheable(sql: string): boolean {
  if (PRAGMA_STATEMENT.test(sql)) {
    return CACHEABLE_READ_ONLY_PRAGMA.test(sql)
  }
  return !sql.replace(AGGREGATE_STAR, '').includes('*')
}

function loadNodeSqlite(): unknown {
  return typeof process.getBuiltinModule === 'function'
    ? process.getBuiltinModule('node:sqlite')
    : undefined
}

// Node 18 SSH companions import this module without opening SQLite; load the builtin lazily.
function loadDatabaseSync(): typeof DatabaseSync {
  const sqlite = loadNodeSqlite()
  if (!hasDatabaseSync(sqlite)) {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  return sqlite.DatabaseSync
}

function hasFunctionProperty<K extends string>(
  value: unknown,
  key: K
): value is Record<K, (...args: never[]) => unknown> {
  return (
    typeof value === 'object' && value !== null && typeof Reflect.get(value, key) === 'function'
  )
}

function hasDatabaseSync(value: unknown): value is { DatabaseSync: typeof DatabaseSync } {
  return hasFunctionProperty(value, 'DatabaseSync')
}

function hasBackup(value: unknown): value is { backup: typeof backup } {
  return hasFunctionProperty(value, 'backup')
}

export function isSqliteAvailable(): boolean {
  try {
    return hasNodeSqliteReaderApi(loadNodeSqlite())
  } catch {
    return false
  }
}

class SyncDatabase {
  private readonly db: DatabaseSync
  private readonly readOnly: boolean
  private readonly readBigInts: boolean
  private readonly statementCache = new Map<string, SqliteStatement>()
  private lastPreparedSql: string | undefined
  private lastPreparedStmt: SqliteStatement | undefined
  private lastQueryAt = 0
  private activityTrackingSuppressedDepth = 0
  /** Names this database in main-thread stall reports. */
  private readonly label: string
  private readonly noteQueryActivity = (): void => {
    if (this.activityTrackingSuppressedDepth === 0) {
      this.lastQueryAt = Date.now()
    }
  }

  constructor(path: SqlitePath, options: SyncDatabaseOptions = {}) {
    this.label = basename(String(path))
    const readOnly = options.readonly === true || options.foreignReadOnly === true
    this.readOnly = readOnly
    this.readBigInts = options.readBigInts === true
    if (options.fileMustExist && path !== ':memory:' && !existsSync(path)) {
      throw new Error(`SQLite database does not exist: ${String(path)}`)
    }
    const DatabaseSync = loadDatabaseSync()
    const openDb = (openReadOnly: boolean | undefined): DatabaseSync =>
      new DatabaseSync(
        path,
        options.foreignReadOnly
          ? {
              readOnly: openReadOnly,
              ...(options.readBigInts ? { readBigInts: true } : {}),
              timeout: options.timeout,
              defensive: true,
              limits: { attach: 0 }
            }
          : {
              readOnly: openReadOnly,
              ...(options.readBigInts ? { readBigInts: true } : {}),
              timeout: options.timeout
            }
      )
    this.db = openDb(readOnly || options.readonly)
    if (options.foreignReadOnly) {
      try {
        this.applyPragma('query_only = ON')
        this.applyPragma('trusted_schema = OFF')
      } catch (error) {
        this.db.close()
        throw error
      }
    }
    // Bun's read-only handle cannot create a WAL database's missing -shm. A brief writable handle
    // creates it, so this connection stays truly read-only (TEMP tables still work). existsSync:
    // that writable open would create a file unlinked since the read-only open.
    if ('bun' in process.versions && readOnly && this.isWalIndexMissing() && existsSync(path)) {
      let bootstrap: DatabaseSync | undefined
      try {
        bootstrap = openDb(false)
        bootstrap.exec(
          options.foreignReadOnly
            ? 'PRAGMA trusted_schema = OFF; PRAGMA schema_version'
            : 'PRAGMA schema_version'
        )
        // Attach to the -shm before the bootstrap's close, which would otherwise delete it.
        this.readHeader()
      } catch {
        // Keep the read-only handle; its reads surface the failure as they do on Node.
      } finally {
        bootstrap?.close()
      }
    }
  }

  /** The first read is where a WAL database opens its -shm. */
  private readHeader(): void {
    this.applyPragma('schema_version')
  }

  private isWalIndexMissing(): boolean {
    try {
      this.readHeader()
      return false
    } catch (error) {
      // The read-only open itself succeeded, which proves the file exists.
      return (
        classifySqliteReadFailure({ error, databaseFileExists: true }) === 'wal-index-unavailable'
      )
    }
  }

  private clearStatementCache(force = false): void {
    for (const statement of this.statementCache.values()) {
      try {
        statement.close?.(force)
      } catch {
        // Ignore already-finalized statements.
      }
    }
    this.statementCache.clear()
    this.lastPreparedSql = undefined
    this.lastPreparedStmt = undefined
  }

  get lastActivityAt(): number {
    return this.lastQueryAt
  }

  /** Runs internal maintenance probes without refreshing the connection's idle-shrink activity clock. */
  withoutActivityTracking<T>(operation: () => T): T {
    this.activityTrackingSuppressedDepth += 1
    try {
      return operation()
    } finally {
      this.activityTrackingSuppressedDepth -= 1
    }
  }

  exec(sql: string): void {
    this.noteQueryActivity()
    // Invalidate before DDL so partially applied batches cannot retain stale statements.
    if (SCHEMA_CHANGING_SQL.test(sql)) {
      this.clearStatementCache()
    }
    const call = enterSyncCall(this.label, sql)
    try {
      this.db.exec(sql)
    } finally {
      exitSyncCall(call, this.label, sql)
    }
  }

  function(name: string, callback: Parameters<DatabaseSync['function']>[1]): void {
    this.db.function(name, callback)
  }

  prepare(sql: string): SqliteStatement {
    if (sql === this.lastPreparedSql && this.lastPreparedStmt !== undefined) {
      return this.lastPreparedStmt
    }
    const cached = this.statementCache.get(sql)
    if (cached) {
      this.statementCache.delete(sql)
      this.statementCache.set(sql, cached)
      this.lastPreparedSql = sql
      this.lastPreparedStmt = cached
      return cached
    }
    const statement = new NodeSqliteStatement(
      () => this.db.prepare(sql),
      this.label,
      sql,
      this.readBigInts,
      this.noteQueryActivity
    )
    if (isStatementCacheable(sql)) {
      if (this.statementCache.size >= STATEMENT_CACHE_LIMIT) {
        const oldest = this.statementCache.keys().next().value
        if (oldest !== undefined) {
          const evicted = this.statementCache.get(oldest)
          this.statementCache.delete(oldest)
          if (this.lastPreparedSql === oldest) {
            this.lastPreparedSql = undefined
            this.lastPreparedStmt = undefined
          }
          try {
            evicted?.close?.()
          } catch {
            // Ignore already-finalized statements.
          }
        }
      }
      this.statementCache.set(sql, statement)
      this.lastPreparedSql = sql
      this.lastPreparedStmt = statement
    }
    return statement
  }

  pragma(sql: string, options?: PragmaOptions): unknown {
    return SHRINK_MEMORY_PRAGMA.test(sql)
      ? this.withoutActivityTracking(() => this.applyPragma(sql, options))
      : this.applyPragma(sql, options)
  }

  private applyPragma(sql: string, options?: PragmaOptions): unknown {
    const fullSql = `PRAGMA ${sql}`
    const cacheable = isStatementCacheable(fullSql)
    const statement = this.prepare(fullSql)
    try {
      if (options?.simple) {
        const row = statement.get()
        return row ? Object.values(row)[0] : undefined
      }
      return statement.all()
    } finally {
      if (!cacheable) {
        statement.close?.()
      }
    }
  }

  get isTransaction(): boolean {
    return this.db.isTransaction
  }

  /** Keep the source open until completion. */
  async backup(path: string, options?: BackupOptions): Promise<void> {
    if (this.db.isTransaction) {
      throw new Error('SQLite backup requires an idle database connection')
    }
    const sqlite = loadNodeSqlite()
    if (!hasBackup(sqlite)) {
      throw new Error('Asynchronous SQLite backup is unavailable in this Node.js runtime')
    }
    await sqlite.backup(this.db, path, options ?? {})
  }

  close(): void {
    this.clearStatementCache(true)
    if ('bun' in process.versions && !this.readOnly) {
      try {
        // No busy wait: readers degrade TRUNCATE to a partial checkpoint instead of stalling close.
        this.applyPragma('busy_timeout = 0')
        this.applyPragma('wal_checkpoint(TRUNCATE)')
      } catch {
        // Ignore when database is not in WAL mode or cannot checkpoint.
      }
    }
    if ('bun' in process.versions) {
      // Under Bun's node:sqlite, un-finalized StatementSync wrappers keep sqlite3_close() deferred
      // until GC, causing macOS SQLITE_IOERR_VNODE (6922) if the file is immediately linked/removed.
      runBunSyncGc()
    }
    this.db.close()
  }
}

type BunGcHost = {
  gc: (sync?: boolean) => void
}

function hasBunGcHost(value: unknown): value is { Bun: BunGcHost } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'Bun' in value &&
    hasFunctionProperty(value.Bun, 'gc')
  )
}

function runBunSyncGc(): void {
  const root: unknown = globalThis
  if (hasBunGcHost(root)) {
    root.Bun.gc(true)
  }
}

namespace SyncDatabase {
  export type Database = SyncDatabase
  export type Statement = SqliteStatement
  export type BindValue = SQLInputValue
}

export default SyncDatabase
