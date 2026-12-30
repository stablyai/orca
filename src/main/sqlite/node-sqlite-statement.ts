import type { StatementResultingChanges } from 'node:sqlite'
import { SqliteIntegerReader } from './sqlite-integer-reader'
import {
  bindingBytes,
  type SqliteBindings,
  type SqliteRow,
  type SqliteStatement
} from './sqlite-statement'
import { enterSyncCall, exitSyncCall } from '../diagnostics/main-sync-calls'

// Distinct from SqliteStatement so Bun AOT proves the wrapped handle is never another NodeSqliteStatement.
export type RawSqliteStatement = {
  all(...parameters: SqliteBindings): SqliteRow[]
  get(...parameters: SqliteBindings): SqliteRow | undefined
  run(...parameters: SqliteBindings): StatementResultingChanges
  iterate(...parameters: SqliteBindings): IterableIterator<SqliteRow>
  setReadBigInts(enabled: boolean): void
  close?(): void
}

export type SqliteStatementOwner = {
  prepareRaw(sql: string): RawSqliteStatement
  readExactWriteMetadata(): StatementResultingChanges
  hasOverriddenWriteMetadataFunctions(): boolean
  noteQueryActivity(): void
}

// SQLite retains bound text/blob values until rebinding or statement finalization.
const LARGE_BINDING_BYTES = 64 * 1024
// Bun's node:sqlite enforces safe-int RangeError natively (including INT64_MIN) without BigInt allocation.
const NATIVE_READ_SAFE_INTS = 'bun' in process.versions

function hasLargeBinding(parameters: SqliteBindings): boolean {
  const count = parameters.length
  if (count === 0) {
    return false
  }
  let textUnits = 0
  let blobBytes = 0
  for (let i = 0; i < count; i += 1) {
    const value = parameters[i]
    if (typeof value === 'string') {
      textUnits += value.length
    } else if (typeof value === 'object' && value !== null && ArrayBuffer.isView(value)) {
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

function callAll(statement: RawSqliteStatement, parameters: SqliteBindings): SqliteRow[] {
  switch (parameters.length) {
    case 0:
      return statement.all()
    case 1:
      return statement.all(parameters[0])
    case 2:
      return statement.all(parameters[0], parameters[1])
    case 3:
      return statement.all(parameters[0], parameters[1], parameters[2])
    default:
      return statement.all(...parameters)
  }
}

function callGet(statement: RawSqliteStatement, parameters: SqliteBindings): SqliteRow | undefined {
  switch (parameters.length) {
    case 0:
      return statement.get()
    case 1:
      return statement.get(parameters[0])
    case 2:
      return statement.get(parameters[0], parameters[1])
    case 3:
      return statement.get(parameters[0], parameters[1], parameters[2])
    default:
      return statement.get(...parameters)
  }
}

function callRun(
  statement: RawSqliteStatement,
  parameters: SqliteBindings
): StatementResultingChanges {
  switch (parameters.length) {
    case 0:
      return statement.run()
    case 1:
      return statement.run(parameters[0])
    case 2:
      return statement.run(parameters[0], parameters[1])
    case 3:
      return statement.run(parameters[0], parameters[1], parameters[2])
    default:
      return statement.run(...parameters)
  }
}

function callIterate(
  statement: RawSqliteStatement,
  parameters: SqliteBindings
): IterableIterator<SqliteRow> {
  switch (parameters.length) {
    case 0:
      return statement.iterate()
    case 1:
      return statement.iterate(parameters[0])
    case 2:
      return statement.iterate(parameters[0], parameters[1])
    case 3:
      return statement.iterate(parameters[0], parameters[1], parameters[2])
    default:
      return statement.iterate(...parameters)
  }
}

function isFinalizedStateError(error: unknown): boolean {
  return Boolean(
    error && typeof error === 'object' && 'code' in error && error.code === 'ERR_INVALID_STATE'
  )
}

function safeCloseStatement(target: RawSqliteStatement | undefined): void {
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

  private statement: RawSqliteStatement | undefined

  private nativeReadBigInts: boolean

  private activeIterators = 0

  private pendingClose: RawSqliteStatement[] | undefined

  constructor(
    private readonly owner: SqliteStatementOwner,
    /** SQL text compiled for this statement and named in main-thread stall reports. */
    private readonly sql: string,
    /** Database named in main-thread stall reports. */
    private readonly database = '',
    private readonly dbDefaultReadBigInts = false
  ) {
    this.integers = new SqliteIntegerReader(dbDefaultReadBigInts)
    const initialReadBigInts = NATIVE_READ_SAFE_INTS ? dbDefaultReadBigInts : true
    this.nativeReadBigInts = initialReadBigInts
    this.statement = this.prepareStatement(initialReadBigInts)
  }

  private prepareStatement(readBigInts: boolean): RawSqliteStatement {
    const statement = this.owner.prepareRaw(this.sql)
    // Node builds overflow their INT64_MIN guard in number mode, and both runtimes round large rowids on run().
    if (readBigInts !== this.dbDefaultReadBigInts) {
      statement.setReadBigInts(readBigInts)
    }
    return statement
  }

  private activeStatement(wantBigInts: boolean): RawSqliteStatement {
    let statement = this.statement
    if (statement === undefined) {
      statement = this.prepareStatement(wantBigInts)
      this.statement = statement
      this.nativeReadBigInts = wantBigInts
    } else if (this.nativeReadBigInts !== wantBigInts) {
      statement.setReadBigInts(wantBigInts)
      this.nativeReadBigInts = wantBigInts
    }
    return statement
  }

  all(...parameters: SqliteBindings): SqliteRow[] {
    this.owner.noteQueryActivity()
    const call = enterSyncCall(this.database, this.sql)
    const wantBigInts = NATIVE_READ_SAFE_INTS ? this.integers.readBigInts : true
    let rows: SqliteRow[]
    let ephemeral: RawSqliteStatement | undefined
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement(wantBigInts))
          : this.activeStatement(wantBigInts)
      rows = callAll(statement, parameters)
    } finally {
      if (ephemeral !== undefined) {
        safeCloseStatement(ephemeral)
      }
      exitSyncCall(call, this.database, this.sql)
    }
    if (!NATIVE_READ_SAFE_INTS && !this.integers.readBigInts) {
      for (let i = 0; i < rows.length; i += 1) {
        this.integers.row(rows[i])
      }
    }
    return rows
  }

  get(...parameters: SqliteBindings): SqliteRow | undefined {
    this.owner.noteQueryActivity()
    const call = enterSyncCall(this.database, this.sql)
    const wantBigInts = NATIVE_READ_SAFE_INTS ? this.integers.readBigInts : true
    let row: SqliteRow | undefined
    let ephemeral: RawSqliteStatement | undefined
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement(wantBigInts))
          : this.activeStatement(wantBigInts)
      row = callGet(statement, parameters)
    } finally {
      if (ephemeral !== undefined) {
        safeCloseStatement(ephemeral)
      }
      exitSyncCall(call, this.database, this.sql)
    }
    if (NATIVE_READ_SAFE_INTS || row === undefined) {
      return row
    }
    return this.integers.row(row)
  }

  run(...parameters: SqliteBindings): StatementResultingChanges {
    this.owner.noteQueryActivity()
    const call = enterSyncCall(this.database, this.sql)
    const useExactBigIntRun =
      !NATIVE_READ_SAFE_INTS || this.owner.hasOverriddenWriteMetadataFunctions()
    const wantBigInts = useExactBigIntRun ? true : this.integers.readBigInts
    let ephemeral: RawSqliteStatement | undefined
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement(wantBigInts))
          : this.activeStatement(wantBigInts)
      const result = callRun(statement, parameters)
      if (useExactBigIntRun) {
        return this.integers.result(result)
      }
      if (
        wantBigInts ||
        (Number.isSafeInteger(result.changes) && Number.isSafeInteger(result.lastInsertRowid))
      ) {
        return result
      }
      // Recover exact 64-bit write metadata without BigInt allocation on the common safe-int path.
      return this.integers.result(this.owner.readExactWriteMetadata())
    } finally {
      if (ephemeral !== undefined) {
        safeCloseStatement(ephemeral)
      }
      exitSyncCall(call, this.database, this.sql)
    }
  }

  *iterate(...parameters: SqliteBindings): IterableIterator<SqliteRow> {
    this.owner.noteQueryActivity()
    const wantBigInts = NATIVE_READ_SAFE_INTS ? this.integers.readBigInts : true
    let rows: IterableIterator<SqliteRow> | undefined
    let ephemeral: RawSqliteStatement | undefined
    let borrowed: RawSqliteStatement | undefined
    let finished = false
    try {
      const statement =
        hasLargeBinding(parameters) || this.activeIterators > 0
          ? (ephemeral = this.prepareStatement(wantBigInts))
          : (borrowed = this.activeStatement(wantBigInts))
      if (borrowed) {
        this.activeIterators += 1
      }
      rows = callIterate(statement, parameters)
      parameters.length = 0
      let currentBigInts = wantBigInts
      while (true) {
        if (NATIVE_READ_SAFE_INTS && currentBigInts !== this.integers.readBigInts) {
          currentBigInts = this.integers.readBigInts
          statement.setReadBigInts(currentBigInts)
          if (statement === this.statement) {
            this.nativeReadBigInts = currentBigInts
          }
        }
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
        yield NATIVE_READ_SAFE_INTS ? step.value : this.integers.row(step.value)
      }
    } finally {
      try {
        // A consumer that stops early must still reset the statement, or its read snapshot stays pinned.
        if (!finished) {
          safeReturnIterator(rows)
        }
      } finally {
        rows = undefined
        if (ephemeral !== undefined) {
          safeCloseStatement(ephemeral)
        }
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
      if (cached !== undefined) {
        safeCloseStatement(cached)
      }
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
