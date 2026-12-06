import type { StatementResultingChanges } from 'node:sqlite'
import { SqliteIntegerReader } from './sqlite-integer-reader'
import type { SqliteBindings, SqliteRow, SqliteStatement } from './sqlite-statement'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'

// SQLite retains bound text/blob values until rebinding or statement finalization.
const LARGE_BINDING_BYTES = 64 * 1024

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
    private readonly afterExecution?: () => void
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
    const call = enterSyncCall(this.database, this.sql)
    let rows: SqliteRow[]
    try {
      rows = this.execution(parameters).all(...parameters)
    } finally {
      exitSyncCall(call, this.database, this.sql)
      this.afterExecution?.()
    }
    if (!this.integers.readBigInts) {
      for (let i = 0; i < rows.length; i += 1) {
        this.integers.row(rows[i])
      }
    }
    return rows
  }

  get(...parameters: SqliteBindings): SqliteRow | undefined {
    const call = enterSyncCall(this.database, this.sql)
    let row: SqliteRow | undefined
    try {
      row = this.execution(parameters).get(...parameters)
    } finally {
      exitSyncCall(call, this.database, this.sql)
      this.afterExecution?.()
    }
    return row === undefined ? undefined : this.integers.row(row)
  }

  run(...parameters: SqliteBindings): StatementResultingChanges {
    const call = enterSyncCall(this.database, this.sql)
    try {
      return this.integers.result(this.execution(parameters).run(...parameters))
    } finally {
      exitSyncCall(call, this.database, this.sql)
      this.afterExecution?.()
    }
  }

  *iterate(...parameters: SqliteBindings): IterableIterator<SqliteRow> {
    let rows: IterableIterator<SqliteRow> | undefined
    let finished = false
    try {
      rows = this.execution(parameters).iterate(...parameters)
      parameters.length = 0
      while (true) {
        // Each step runs SQLite synchronously, so a stall report can name it like get() and all().
        const call = enterSyncCall(this.database, this.sql)
        let step: IteratorResult<SqliteRow>
        try {
          step = rows.next()
        } finally {
          exitSyncCall(call, this.database, this.sql)
        }
        if (step.done) {
          finished = true
          break
        }
        yield this.integers.row(step.value)
      }
    } finally {
      // A consumer that stops early must still reset the statement, or its read snapshot stays pinned.
      if (!finished) {
        rows?.return?.()
      }
      rows = undefined
      parameters.length = 0
      this.afterExecution?.()
    }
  }

  setReadBigInts(enabled: boolean): void {
    this.integers.readBigInts = enabled
  }
}
