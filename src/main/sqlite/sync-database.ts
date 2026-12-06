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
const SCHEMA_CHANGING_SQL = /\b(?:ALTER|CREATE|DROP|REINDEX|VACUUM|ATTACH|DETACH)\b/i
const TRANSACTION_END_SQL = /\b(?:COMMIT|END|ROLLBACK|RELEASE)\b/i

// Reused wildcard rows can retain stale column names after DDL; PRAGMAs are one-shot settings.
function isStatementCacheable(sql: string): boolean {
  return !PRAGMA_STATEMENT.test(sql) && !sql.replace(AGGREGATE_STAR, '').includes('*')
}

// Node 18 SSH companions import this module without opening SQLite; load the builtin lazily.
function loadDatabaseSync(): typeof DatabaseSync {
  if (typeof process.getBuiltinModule !== 'function') {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  const sqlite: unknown = process.getBuiltinModule('node:sqlite')
  if (!hasDatabaseSync(sqlite)) {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  return sqlite.DatabaseSync
}

function hasDatabaseSync(value: unknown): value is { DatabaseSync: typeof DatabaseSync } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'DatabaseSync' in value &&
    typeof value.DatabaseSync === 'function'
  )
}

function hasBackup(value: unknown): value is { backup: typeof backup } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'backup' in value &&
    typeof value.backup === 'function'
  )
}

export function isSqliteAvailable(): boolean {
  try {
    const sqlite: unknown = process.getBuiltinModule?.('node:sqlite')
    return hasNodeSqliteReaderApi(sqlite)
  } catch {
    return false
  }
}

class SyncDatabase {
  private readonly db: DatabaseSync
  private readonly readOnly: boolean
  private readonly statementCache = new Map<string, SqliteStatement>()
  private lastPreparedSql: string | undefined
  private lastPreparedStmt: SqliteStatement | undefined
  private transactionEndListeners: Set<() => void> | undefined
  /** Names this database in main-thread stall reports. */
  private readonly label: string

  constructor(path: SqlitePath, options: SyncDatabaseOptions = {}) {
    this.label = basename(String(path))
    this.readOnly = options.readonly === true
    if (options.fileMustExist && path !== ':memory:' && !existsSync(path)) {
      throw new Error(`SQLite database does not exist: ${String(path)}`)
    }
    const DatabaseSync = loadDatabaseSync()
    const openDb = (readOnly: boolean | undefined): DatabaseSync =>
      new DatabaseSync(path, { readOnly, timeout: options.timeout })
    this.db = openDb(options.readonly)
    // Bun's read-only handle cannot create a WAL database's missing -shm. A brief writable handle
    // creates it, so this connection stays truly read-only (TEMP tables still work). existsSync:
    // that writable open would create a file unlinked since the read-only open.
    if (
      'bun' in process.versions &&
      options.readonly === true &&
      this.isWalIndexMissing() &&
      existsSync(path)
    ) {
      let bootstrap: DatabaseSync | undefined
      try {
        bootstrap = openDb(false)
        bootstrap.exec('PRAGMA schema_version')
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

  exec(sql: string): void {
    // Invalidate before DDL so partially applied batches cannot retain stale statements.
    if (SCHEMA_CHANGING_SQL.test(sql)) {
      this.statementCache.clear()
      this.lastPreparedSql = undefined
      this.lastPreparedStmt = undefined
    }
    const call = enterSyncCall(this.label, sql)
    try {
      this.db.exec(sql)
    } finally {
      exitSyncCall(call, this.label, sql)
      this.notifyTransactionEnd()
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
      TRANSACTION_END_SQL.test(sql) ? this.notifyTransactionEnd : undefined
    )
    if (isStatementCacheable(sql)) {
      if (this.statementCache.size >= STATEMENT_CACHE_LIMIT) {
        const oldest = this.statementCache.keys().next().value
        if (oldest !== undefined) {
          this.statementCache.delete(oldest)
        }
      }
      this.statementCache.set(sql, statement)
      this.lastPreparedSql = sql
      this.lastPreparedStmt = statement
    }
    return statement
  }

  pragma(sql: string, options?: PragmaOptions): unknown {
    return this.applyPragma(sql, options)
  }

  private applyPragma(sql: string, options?: PragmaOptions): unknown {
    const statement = this.prepare(`PRAGMA ${sql}`)
    if (options?.simple) {
      const row = statement.get()
      if (!row) {
        return undefined
      }
      return Object.values(row)[0]
    }
    return statement.all()
  }

  get isTransaction(): boolean {
    return this.db.isTransaction
  }

  /** Runs after an explicit transaction ends, including rollback and the outermost savepoint. */
  onTransactionEnd(listener: () => void): () => void {
    const listeners = (this.transactionEndListeners ??= new Set())
    listeners.add(listener)
    this.notifyTransactionEnd()
    return () => {
      listeners.delete(listener)
      if (this.transactionEndListeners === listeners && listeners.size === 0) {
        this.transactionEndListeners = undefined
      }
    }
  }

  private readonly notifyTransactionEnd = (): void => {
    const listeners = this.transactionEndListeners
    if (!listeners || this.db.isTransaction) {
      return
    }
    this.transactionEndListeners = undefined
    queueMicrotask(() => listeners.forEach((listener) => listener()))
  }

  /** Keep the source open until completion. */
  async backup(path: string, options?: BackupOptions): Promise<void> {
    if (this.db.isTransaction) {
      throw new Error('SQLite backup requires an idle database connection')
    }
    const sqlite: unknown =
      typeof process.getBuiltinModule === 'function'
        ? process.getBuiltinModule('node:sqlite')
        : undefined
    if (!hasBackup(sqlite)) {
      throw new Error('Asynchronous SQLite backup is unavailable in this Node.js runtime')
    }
    await sqlite.backup(this.db, path, options ?? {})
  }

  close(): void {
    this.transactionEndListeners?.clear()
    this.transactionEndListeners = undefined
    this.statementCache.clear()
    this.lastPreparedSql = undefined
    this.lastPreparedStmt = undefined
    if ('bun' in process.versions && !this.readOnly) {
      try {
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
  if (typeof value !== 'object' || value === null || !('Bun' in value)) {
    return false
  }
  const bun: unknown = value.Bun
  return typeof bun === 'object' && bun !== null && 'gc' in bun && typeof bun.gc === 'function'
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
