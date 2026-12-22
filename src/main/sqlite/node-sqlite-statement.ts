import type { StatementResultingChanges } from 'node:sqlite'
import { SqliteIntegerReader } from './sqlite-integer-reader'
import {
  bindingBytes,
  type SqliteBindings,
  type SqliteRow,
  type SqliteStatement
} from './sqlite-statement'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'

// SQLite retains bound text/blob values until rebinding or statement finalization.
const LARGE_BINDING_BYTES = 64 * 1024

function hasLargeBinding(parameters: SqliteBindings): boolean {
  let textUnits = 0
  let blobBytes = 0
  for (let i = 0; i < parameters.length; i += 1) {
    const value = parameters[i]
    if (typeof value === 'string') {
      textUnits += value.length
    } else if (ArrayBuffer.isView(value)) {
      blobBytes += value.byteLength
    }
    if (blobBytes + textUnits > LARGE_BINDING_BYTES) {
      return true
    }
  }
  // Each UTF-16 unit takes at most three UTF-8 bytes. Measure only ambiguous bindings.
  return (
    blobBytes + 3 * textUnits > LARGE_BINDING_BYTES &&
    bindingBytes(parameters) > LARGE_BINDING_BYTES
  )
}

function isFinalizedStateError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && 'code' in error && error.code === 'ERR_INVALID_STATE'
  )
}

function safeCloseStatement(target: SqliteStatement | undefined): void {
  try {
    target?.close?.()
  } catch (error) {
    if (!isFinalizedStateError(error)) {
      throw error
    }
  }
}

function safeReturnIterator(rows: IterableIterator<SqliteRow> | undefined): void {
  try {
    rows?.return?.()
  } catch (error) {
    if (!isFinalizedStateError(error)) {
      throw error
    }
  }
}

export class NodeSqliteStatement implements SqliteStatement {
  private readonly integers: SqliteIntegerReader

  private statement: SqliteStatement | undefined

  private activeIterators = 0

  private pendingClose: SqliteStatement[] | undefined

  constructor(
    private readonly prepare: () => SqliteStatement,
    /** Database and SQL named in main-thread stall reports. */
    private readonly database = '',
    private readonly sql = '',
    readBigInts = false,
    private readonly onActivity?: () => void,
    private readonly indexedParameterMap?: readonly number[]
  ) {
    this.integers = new SqliteIntegerReader(readBigInts)
    this.statement = this.prepareStatement()
  }

  private parameters(parameters: SqliteBindings): SqliteBindings {
    return this.indexedParameterMap
      ? this.indexedParameterMap.map((index) => parameters[index]!)
      : parameters
  }

  private prepareStatement(): SqliteStatement {
    const statement = this.prepare()
    // Native number reads overflow their INT64_MIN guard on some builds and round insert rowids.
    statement.setReadBigInts(true)
    return statement
  }

  private activeStatement(): SqliteStatement {
    return (this.statement ??= this.prepareStatement())
  }

  all(...parameters: SqliteBindings): SqliteRow[] {
    this.onActivity?.()
    parameters = this.parameters(parameters)
    const call = enterSyncCall(this.database, this.sql)
    let rows: SqliteRow[]
    let ephemeral: SqliteStatement | undefined
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement())
          : this.activeStatement()
      rows = statement.all(...parameters)
    } finally {
      safeCloseStatement(ephemeral)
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
    this.onActivity?.()
    parameters = this.parameters(parameters)
    const call = enterSyncCall(this.database, this.sql)
    let row: SqliteRow | undefined
    let ephemeral: SqliteStatement | undefined
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement())
          : this.activeStatement()
      row = statement.get(...parameters)
    } finally {
      safeCloseStatement(ephemeral)
      exitSyncCall(call, this.database, this.sql)
    }
    return row === undefined ? undefined : this.integers.row(row)
  }

  run(...parameters: SqliteBindings): StatementResultingChanges {
    this.onActivity?.()
    parameters = this.parameters(parameters)
    const call = enterSyncCall(this.database, this.sql)
    let ephemeral: SqliteStatement | undefined
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement())
          : this.activeStatement()
      return this.integers.result(statement.run(...parameters))
    } finally {
      safeCloseStatement(ephemeral)
      exitSyncCall(call, this.database, this.sql)
    }
  }

  *iterate(...parameters: SqliteBindings): IterableIterator<SqliteRow> {
    this.onActivity?.()
    parameters = this.parameters(parameters)
    let rows: IterableIterator<SqliteRow> | undefined
    let ephemeral: SqliteStatement | undefined
    let borrowed: SqliteStatement | undefined
    let finished = false
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement())
          : (borrowed = this.activeStatement())
      if (borrowed) {
        this.activeIterators += 1
      }
      rows = statement.iterate(...parameters)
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
      try {
        // A consumer that stops early must still reset the statement, or its read snapshot stays pinned.
        if (!finished) {
          safeReturnIterator(rows)
        }
      } finally {
        rows = undefined
        safeCloseStatement(ephemeral)
        if (borrowed) {
          this.activeIterators -= 1
          if (this.activeIterators === 0 && this.pendingClose) {
            const retired = this.pendingClose
            this.pendingClose = undefined
            for (const stmt of retired) {
              safeCloseStatement(stmt)
            }
          }
        }
        parameters.length = 0
      }
    }
  }

  setReadBigInts(enabled: boolean): void {
    this.integers.readBigInts = enabled
  }

  close(force = false): void {
    const cached = this.statement
    this.statement = undefined
    if (force) {
      safeCloseStatement(cached)
      if (this.pendingClose) {
        const retired = this.pendingClose
        this.pendingClose = undefined
        for (const stmt of retired) {
          safeCloseStatement(stmt)
        }
      }
      return
    }
    if (!cached) {
      return
    }
    // Defer finalization while an iterator is suspended mid-scan so Node does not throw ERR_INVALID_STATE.
    if (this.activeIterators > 0) {
      ;(this.pendingClose ??= []).push(cached)
      return
    }
    safeCloseStatement(cached)
  }
}
