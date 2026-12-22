import { createHash } from 'node:crypto'

// Postgres keeps each prepared statement, and its plan, in every connection that ran it, until the
// connection closes. So only a text that keeps coming back is prepared, and only so many of them;
// past the limit, texts run as they do with this off.
export const PREPARED_STATEMENTS_MAX = 300
const USES_BEFORE_PREPARING = 5
const COUNTED_TEXTS_MAX = 2_000

const PREPARABLE = /^\s*(select|with|insert|update|delete)\b/i
// Every column of a table (`SELECT *`, `t.*`, `RETURNING *`), told from `count(*)` and `a * b`. A
// column added while such a statement is prepared makes Postgres refuse to run it.
const READS_EVERY_COLUMN = /(\b(select|all|distinct|returning)|[,.)])\s*\*/i

// Which statements one process prepares, by their final Postgres text.
export class PreparedStatements {
  private readonly uses = new Map<string, number>()
  // Null: never prepared again, since its plan went stale once.
  private readonly names = new Map<string, string | null>()
  private readonly staleErrors = new WeakSet<Error>()

  nameFor(text: string, params: readonly unknown[]): string | undefined {
    const known = this.names.get(text)
    if (known !== undefined) {
      return known ?? undefined
    }
    if (params.length === 0 || this.names.size >= PREPARED_STATEMENTS_MAX) {
      return undefined
    }
    const uses = (this.uses.get(text) ?? 0) + 1
    if (uses < USES_BEFORE_PREPARING) {
      if (this.uses.size >= COUNTED_TEXTS_MAX) {
        this.uses.clear()
      }
      this.uses.set(text, uses)
      return undefined
    }
    this.uses.delete(text)
    if (!PREPARABLE.test(text) || READS_EVERY_COLUMN.test(text)) {
      return undefined
    }
    const name = `orca_${createHash('sha256').update(text).digest('hex').slice(0, 40)}`
    this.names.set(text, name)
    return name
  }

  // A table change can alter what a prepared statement returns (a column's type); Postgres then
  // refuses it before running it, with 0A000. True for that error: the statement is safe to run
  // again, and from now on runs unprepared.
  noteFailure(text: string, name: string | undefined, error: unknown): boolean {
    if (name === undefined || !(error instanceof Error) || Reflect.get(error, 'code') !== '0A000') {
      return false
    }
    this.names.set(text, null)
    this.staleErrors.add(error)
    return true
  }

  isStale(error: unknown): boolean {
    return error instanceof Error && this.staleErrors.has(error)
  }
}
