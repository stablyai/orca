import { performance } from 'node:perf_hooks'
import type { DatabaseSync, StatementSync } from 'node:sqlite'
import {
  type CellInventoryHoldCounts,
  CellInventoryHoldSamples,
  type CellLockHoldSite
} from './cell-inventory-hold-samples.js'
import type {
  RelayDatabase,
  RelayLockOptions,
  RelayTransactionOptions,
  SqlRow
} from './database.js'
import { type MeasuredHold, recordMeasuredHold } from './measured-lock-hold.js'
import { returnsRows } from './sql-statements.js'

const SQLITE_STATEMENT_CACHE_MAX = 256

type CloseableStatementSync = StatementSync & { close?: () => void }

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

class SqliteTransaction implements RelayDatabase {
  readonly dialect = 'sqlite' as const
  private held: { fromMs: number; site: CellLockHoldSite } | undefined

  constructor(
    protected readonly database: DatabaseSync,
    protected readonly statements: SqliteStatementCache
  ) {}

  consumeHold(): MeasuredHold | undefined {
    if (this.held === undefined) {
      return undefined
    }
    const hold = { holdMs: performance.now() - this.held.fromMs, site: this.held.site }
    this.held = undefined
    return hold
  }

  protected noteHeld(options: RelayLockOptions): void {
    if (options.measureHoldMs && this.held === undefined) {
      this.held = { fromMs: performance.now(), site: options.holdSite ?? 'inventory' }
    }
  }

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

  async queryLocked(
    sql: string,
    params: unknown[] = [],
    options: RelayLockOptions = {}
  ): Promise<SqlRow[]> {
    const rows = await this.query(sql, params)
    this.noteHeld(options)
    return rows
  }

  async transaction<T>(
    operation: (transaction: RelayDatabase) => Promise<T>,
    _options: RelayTransactionOptions = {}
  ): Promise<T> {
    return await operation(this)
  }

  async close(): Promise<void> {}
}

export class SqliteDatabase extends SqliteTransaction {
  private tail: Promise<void> = Promise.resolve()
  private readonly holds = new CellInventoryHoldSamples()

  constructor(database: DatabaseSync) {
    super(database, new SqliteStatementCache(database))
  }

  consumeHoldCounts(): CellInventoryHoldCounts {
    return this.holds.consumeCounts()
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

  override async transaction<T>(operation: (transaction: RelayDatabase) => Promise<T>): Promise<T> {
    const previous = this.tail
    let release!: () => void
    this.tail = new Promise((resolve) => (release = resolve))
    await previous
    try {
      this.database.exec('BEGIN IMMEDIATE')
      const transaction = new SqliteTransaction(this.database, this.statements)
      try {
        const result = await operation(transaction)
        this.database.exec('COMMIT')
        recordMeasuredHold(this.holds, transaction)
        return result
      } catch (error) {
        if (this.database.isTransaction) {
          this.database.exec('ROLLBACK')
        }
        throw error
      }
    } finally {
      release()
    }
  }

  override async close(): Promise<void> {
    await this.tail
    this.statements.clear()
    this.database.close()
  }
}
