import type { CellLockHoldSite } from './cell-inventory-hold-samples.js'

export type SqlRow = Record<string, unknown>
export type RelayLockOptions = {
  failIfUnavailable?: boolean
  // Only honoured inside a transaction: SET LOCAL is a no-op in autocommit.
  lockTimeoutMs?: number
  // Report how long this lock is held to COMMIT. The hold, not the wait, is what
  // forms the queue, and nothing measured it before.
  measureHoldMs?: boolean
  // Labels the measured hold; unset reads as the full-inventory lock.
  holdSite?: CellLockHoldSite
  // The statement carries its own row-lock clause (a CTE locks inside the
  // statement), so none is appended. failIfUnavailable must match that clause.
  lockClauseInStatement?: boolean
}

export type RelayTransactionOptions = { reportRetries?: boolean }

export type RelayDatabase = {
  readonly dialect?: 'sqlite' | 'postgres'
  query(sql: string, params?: unknown[]): Promise<SqlRow[]>
  // Ahead of every queued query() for the next free connection; see
  // PostgresPoolPressure. Absent means plain query().
  queryPriority?(sql: string, params?: unknown[]): Promise<SqlRow[]>
  queryLocked(
    sql: string,
    params?: unknown[],
    options?: RelayLockOptions
  ): Promise<SqlRow[]>
  transaction<T>(
    operation: (transaction: RelayDatabase) => Promise<T>,
    options?: RelayTransactionOptions
  ): Promise<T>
  // Only on a PostgreSQL transaction handle; see commitWithFinalWrite.
  commitWithFinal?(sql: string, params?: unknown[]): Promise<boolean>
  close(): Promise<void>
}

// Final RETURNING write and COMMIT share one PostgreSQL message, avoiding a lock-held round trip; false means already rolled back.
export async function commitWithFinalWrite(
  database: RelayDatabase,
  sql: string,
  params: unknown[] = []
): Promise<boolean> {
  if (database.commitWithFinal) { return await database.commitWithFinal(sql, params) }
  return (await database.query(sql, params)).length > 0
}
