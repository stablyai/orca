import type { SQLInputValue, SQLOutputValue, StatementResultingChanges } from 'node:sqlite'

export type SqliteBindings = SQLInputValue[]
export type SqliteRow = Record<string, SQLOutputValue>

export type SqliteStatement = {
  all(...parameters: SqliteBindings): SqliteRow[]
  get(...parameters: SqliteBindings): SqliteRow | undefined
  run(...parameters: SqliteBindings): StatementResultingChanges
  iterate(...parameters: SqliteBindings): IterableIterator<SqliteRow>
  setReadBigInts(enabled: boolean): void
  close?(force?: boolean): void
}

export function bindingBytes(parameters: SqliteBindings): number {
  let bytes = 0
  for (const value of parameters) {
    if (typeof value === 'string') {
      bytes += Buffer.byteLength(value)
    } else if (ArrayBuffer.isView(value)) {
      bytes += value.byteLength
    }
  }
  return bytes
}
