import Database, { type SqliteStatement } from '../../../sqlite/sync-database'
import type { SqliteBindings, SqliteRow } from '../../../sqlite/sqlite-statement'
import type { JournalSqlWriteVolume } from '../journal-sql-protocol'

const DIRECT_MUTATION = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i
const RETURNING = /\bRETURNING\b/i

function bindingBytes(parameters: SqliteBindings): number {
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

/** Used only by a traced journal writer. Ordinary SQLite connections use the original statement path. */
export class JournalSqlWriteVolumeDatabase extends Database {
  private readonly statements = new WeakMap<SqliteStatement, SqliteStatement>()
  private totalChanges: SqliteStatement | undefined
  private unavailable = false
  private boundBytes = 0
  private measuring = false

  async measureWrite<Value>(
    write: () => Promise<Value>
  ): Promise<{ value: Value; volume?: JournalSqlWriteVolume }> {
    const before = this.readChanges()
    this.boundBytes = 0
    this.measuring = before !== undefined
    try {
      const value = await write()
      const rows = this.rowsSince(before)
      return rows > 0 ? { value, volume: { rows, boundBytes: this.boundBytes } } : { value }
    } finally {
      this.measuring = false
    }
  }

  override prepare(sql: string): SqliteStatement {
    const statement = super.prepare(sql)
    let measured = this.statements.get(statement)
    if (!measured) {
      measured = this.measureStatement(statement, sql)
      this.statements.set(statement, measured)
    }
    return measured
  }

  override close(): void {
    this.totalChanges = undefined
    super.close()
  }

  private measureStatement(statement: SqliteStatement, sql: string): SqliteStatement {
    const returning = RETURNING.test(sql)
    const directMutation = DIRECT_MUTATION.test(sql) && !returning
    return {
      run: (...parameters) => {
        if (directMutation) {
          const result = statement.run(...parameters)
          if (this.measuring && result.changes > 0) {
            this.boundBytes += bindingBytes(parameters)
          }
          return result
        }
        return this.measureBindings(parameters, () => statement.run(...parameters))
      },
      // Row-returning mutations use the same APIs as reads, which expose no changes count.
      get: returning
        ? (...parameters) => this.measureBindings(parameters, () => statement.get(...parameters))
        : statement.get.bind(statement),
      all: returning
        ? (...parameters) => this.measureBindings(parameters, () => statement.all(...parameters))
        : statement.all.bind(statement),
      iterate: returning
        ? (...parameters) => this.measureIterator(statement, parameters)
        : statement.iterate.bind(statement),
      setReadBigInts: statement.setReadBigInts.bind(statement),
      close: () => statement.close?.()
    }
  }

  private measureBindings<Value>(parameters: SqliteBindings, run: () => Value): Value {
    const before = this.measuring && parameters.length > 0 ? this.readChanges() : undefined
    const value = run()
    if (this.rowsSince(before) > 0) {
      this.boundBytes += bindingBytes(parameters)
    }
    return value
  }

  private *measureIterator(
    statement: SqliteStatement,
    parameters: SqliteBindings
  ): IterableIterator<SqliteRow> {
    const rows = statement.iterate(...parameters)
    let bytes = this.measuring ? bindingBytes(parameters) : 0
    parameters.length = 0
    try {
      while (true) {
        const before = bytes > 0 ? this.readChanges() : undefined
        const result = rows.next()
        if (this.rowsSince(before) > 0) {
          this.boundBytes += bytes
          bytes = 0
        }
        if (result.done) {
          return
        }
        yield result.value
      }
    } finally {
      // SQLite can finish a RETURNING write when the consumer resets the cursor early.
      const before = bytes > 0 ? this.readChanges() : undefined
      rows.return?.()
      if (this.rowsSince(before) > 0) {
        this.boundBytes += bytes
      }
    }
  }

  private rowsSince(before: number | undefined): number {
    return before === undefined ? 0 : Math.max(0, (this.readChanges() ?? before) - before)
  }

  private readChanges(): number | undefined {
    if (this.unavailable) {
      return undefined
    }
    try {
      this.totalChanges ??= super.prepare('SELECT total_changes() AS n')
      return Number(this.totalChanges.get()?.n)
    } catch {
      // Diagnostics must never turn a valid write into a failed transaction.
      this.unavailable = true
      return undefined
    }
  }
}
