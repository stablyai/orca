import type { SQLInputValue } from 'node:sqlite'
import type { OrchestrationDb } from './orchestration-db'

/** Rows of a SELECT whose column list the caller spells out next to the row type it reads into. */
export function persistantRows<T>(db: OrchestrationDb, sql: string, ...args: SQLInputValue[]): T[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller's SELECT names exactly the columns of T, from tables whose schema is declared in this feature's stores or the orchestration schema.
  return db.db.prepare(sql).all(...args) as T[]
}

export function persistantRow<T>(
  db: OrchestrationDb,
  sql: string,
  ...args: SQLInputValue[]
): T | undefined {
  return persistantRows<T>(db, sql, ...args)[0]
}
