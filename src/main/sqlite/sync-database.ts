import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import type {
  BackupOptions,
  DatabaseSync,
  SQLInputValue,
  StatementResultingChanges
} from 'node:sqlite'
import { NodeSqliteStatement, type RawSqliteStatement } from './node-sqlite-statement'
import type { SqliteStatement } from './sqlite-statement'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'
import {
  hasBackup,
  isSqliteAvailable,
  isStatementCacheable,
  loadDatabaseSync,
  loadNodeSqlite,
  runBunSyncGc
} from './sync-database-runtime'

export { isSqliteAvailable }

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
const SHRINK_MEMORY_PRAGMA = /^\s*shrink_memory\b/i
const SCHEMA_CHANGING_SQL = /\b(?:ALTER|CREATE|DROP|REINDEX|VACUUM|ATTACH|DETACH)\b/i
const IS_BUN = 'bun' in process.versions

class SyncDatabase {
  private readonly db: DatabaseSync
  private readonly readOnly: boolean
  private readonly readBigInts: boolean
  private readonly statementCache = new Map<string, NodeSqliteStatement>()
  private lastPreparedSql: string | undefined
  private lastPreparedStmt: NodeSqliteStatement | undefined
  private lastQueryAt = 0
  private activityTrackingSuppressedDepth = 0
  private activityListener: (() => void) | null = null
  private writeMetadataFunctionsOverridden = false
  /** Names this database in main-thread stall reports. */
  private readonly label: string

  noteQueryActivity(): void {
    if (this.activityTrackingSuppressedDepth === 0) {
      this.lastQueryAt = Date.now()
      this.activityListener?.()
    }
  }

  prepareRaw(sql: string): RawSqliteStatement {
    return this.db.prepare(sql)
  }

  hasOverriddenWriteMetadataFunctions(): boolean {
    return this.writeMetadataFunctionsOverridden
  }

  readExactWriteMetadata(): StatementResultingChanges {
    const meta = this.prepareRaw(
      'SELECT changes() AS changes, last_insert_rowid() AS lastInsertRowid'
    )
    try {
      meta.setReadBigInts(true)
      const row = meta.get()
      const changes = row?.changes
      const lastInsertRowid = row?.lastInsertRowid
      return {
        changes: typeof changes === 'bigint' || typeof changes === 'number' ? changes : 0,
        lastInsertRowid:
          typeof lastInsertRowid === 'bigint' || typeof lastInsertRowid === 'number'
            ? lastInsertRowid
            : 0
      }
    } finally {
      try {
        meta.close?.()
      } catch {
        // Ignore already-finalized statement.
      }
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
    this.db = new DatabaseSync(path, {
      readOnly,
      ...(options.readBigInts ? { readBigInts: true } : {}),
      timeout: options.timeout,
      ...(options.foreignReadOnly ? { defensive: true, limits: { attach: 0 } } : {})
    })
    if (options.foreignReadOnly) {
      try {
        this.applyPragma('query_only = ON')
        this.applyPragma('trusted_schema = OFF')
      } catch (error) {
        this.db.close()
        throw error
      }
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

  onActivity(listener: (() => void) | null): void {
    this.activityListener = listener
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
    const lower = name.toLowerCase()
    if (lower === 'changes' || lower === 'last_insert_rowid') {
      this.writeMetadataFunctionsOverridden = true
    }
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
    const statement = new NodeSqliteStatement(this, sql, this.label, this.readBigInts)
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
    if (SHRINK_MEMORY_PRAGMA.test(sql)) {
      return this.withoutActivityTracking(() => {
        // SQLite's shrink_memory only frees unused page-cache pages, not cached sqlite3_stmt
        // programs or lookaside slots; clear cached statements first (NodeSqliteStatement lazily re-prepares).
        if (!this.db.isTransaction) {
          this.clearStatementCache()
        }
        return this.applyPragma(sql, options)
      })
    }
    return this.applyPragma(sql, options)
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
    this.activityListener = null
    this.clearStatementCache(true)
    if (IS_BUN && !this.readOnly) {
      try {
        // No busy wait: readers degrade TRUNCATE to a partial checkpoint instead of stalling close.
        this.applyPragma('busy_timeout = 0')
        this.applyPragma('wal_checkpoint(TRUNCATE)')
      } catch {
        // Ignore when database is not in WAL mode or cannot checkpoint.
      }
    }
    if (IS_BUN) {
      // Under Bun's node:sqlite, un-finalized StatementSync wrappers keep sqlite3_close() deferred
      // until GC, causing macOS SQLITE_IOERR_VNODE (6922) if the file is immediately linked/removed.
      runBunSyncGc()
    }
    this.db.close()
  }
}

namespace SyncDatabase {
  export type Database = SyncDatabase
  export type Statement = SqliteStatement
  export type BindValue = SQLInputValue
}

export default SyncDatabase
