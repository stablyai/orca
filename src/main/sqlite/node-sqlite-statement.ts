import type { StatementResultingChanges } from 'node:sqlite'
import { SqliteIntegerReader } from './sqlite-integer-reader'
import type { SqliteBindings, SqliteRow, SqliteStatement } from './sqlite-statement'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'

// SQLite retains bound text/blob values until rebinding or statement finalization.
const LARGE_BINDING_BYTES = 64 * 1024

/** Rows a database's statements changed and the text/blob bytes they bound, counted once turned on. */
export type SqliteWriteCounter = { counting: boolean; rows: number; bytes: number }

function bindingBytes(parameters: SqliteBindings): number {
  let bytes = 0
  for (let i = 0; i < parameters.length; i += 1) {
    const value = parameters[i]
    bytes +=
      typeof value === 'string' ? value.length : ArrayBuffer.isView(value) ? value.byteLength : 0
  }
  return bytes
}

function hasLargeBinding(parameters: SqliteBindings): boolean {
  let bytes = 0
  for (let i = 0; i < parameters.length; i += 1) {
    const value = parameters[i]
    bytes +=
      typeof value === 'string' ? value.length : ArrayBuffer.isView(value) ? value.byteLength : 0
    if (bytes > LARGE_BINDING_BYTES) {
      return true
    }
  }
  return false
}

export class NodeSqliteStatement implements SqliteStatement {
  private readonly integers = new SqliteIntegerReader()

  private readonly statement: SqliteStatement

  constructor(
    private readonly prepare: () => SqliteStatement,
    /** Database and SQL named in main-thread stall reports. */
    private readonly database = '',
    private readonly sql = '',
    private readonly written?: SqliteWriteCounter
  ) {
    this.statement = this.prepareStatement()
  }

  private prepareStatement(): SqliteStatement {
    const statement = this.prepare()
    // Native number reads overflow their INT64_MIN guard on some builds and round insert rowids.
    statement.setReadBigInts(true)
    return statement
  }

  private execution(parameters: SqliteBindings): SqliteStatement {
    return hasLargeBinding(parameters) ? this.prepareStatement() : this.statement
  }

  all(...parameters: SqliteBindings): SqliteRow[] {
    const call = enterSyncCall()
    let rows: SqliteRow[]
    try {
      rows = this.execution(parameters).all(...parameters)
    } finally {
      exitSyncCall(call, this.database, this.sql)
    }
    if (!this.integers.readBigInts) {
      for (let i = 0; i < rows.length; i += 1) {
        this.integers.row(rows[i])
      }
    }
    return rows
  }

  get(...parameters: SqliteBindings): SqliteRow | undefined {
    const call = enterSyncCall()
    let row: SqliteRow | undefined
    try {
      row = this.execution(parameters).get(...parameters)
    } finally {
      exitSyncCall(call, this.database, this.sql)
    }
    return row === undefined ? undefined : this.integers.row(row)
  }

  run(...parameters: SqliteBindings): StatementResultingChanges {
    const call = enterSyncCall()
    try {
      const result = this.integers.result(this.execution(parameters).run(...parameters))
      const written = this.written
      if (written?.counting && Number(result.changes) > 0) {
        written.rows += Number(result.changes)
        written.bytes += bindingBytes(parameters)
      }
      return result
    } finally {
      exitSyncCall(call, this.database, this.sql)
    }
  }

  *iterate(...parameters: SqliteBindings): IterableIterator<SqliteRow> {
    let rows: IterableIterator<SqliteRow> | undefined
    try {
      rows = this.execution(parameters).iterate(...parameters)
      parameters.length = 0
      for (const row of rows) {
        yield this.integers.row(row)
      }
    } finally {
      rows = undefined
      parameters.length = 0
    }
  }

  setReadBigInts(enabled: boolean): void {
    this.integers.readBigInts = enabled
  }
}
