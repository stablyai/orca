import type { DatabaseSync, StatementSync } from 'node:sqlite'
import { AfterCommitQueue } from './after-commit-queue.js'
import type { CloudDatabase, SqlRow } from './cloud-database.js'
import { returnsRows } from './row-returning-sql.js'

const SQLITE_STATEMENT_CACHE_MAX = 256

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

export class SqliteDatabase extends SqliteTransaction {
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
