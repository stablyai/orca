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

// What a prepared statement fails with once a column it uses changed type: Postgres refuses the plan
// (0A000), or still reads a parameter as the old type, so finds no operator or assignment for it
// (42883, 42804) or can't read its value (22P02, 22P03, 22003, 22007, 22008). A caller's own mistake
// gives most of these too.
const STALE_CODES = new Set([
  '0A000',
  '42883',
  '42804',
  '22P02',
  '22P03',
  '22003',
  '22007',
  '22008'
])

// Which statements one process prepares, by their final Postgres text.
export class PreparedStatements {
  private readonly uses = new Map<string, number>()
  // Null: never prepared again, since its plan went stale once.
  private readonly names = new Map<string, string | null>()
  private readonly suspects = new WeakMap<Error, string>()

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

  // Whether running it unprepared could go better. A failed statement changed nothing, so its caller
  // may run it again; what the error means shows only then.
  noteFailure(text: string, name: string | undefined, error: unknown): boolean {
    const suspect =
      name !== undefined &&
      error instanceof Error &&
      STALE_CODES.has(String(Reflect.get(error, 'code')))
    if (suspect) {
      this.suspects.set(error, text)
    }
    return suspect
  }

  isSuspect(error: unknown): error is Error {
    return error instanceof Error && this.suspects.has(error)
  }

  // It went better unprepared, so a table change it was, not the caller's own mistake.
  retire(error: Error): void {
    const text = this.suspects.get(error)
    if (text !== undefined) {
      this.names.set(text, null)
    }
  }
}
