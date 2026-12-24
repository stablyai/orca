import { createHash } from 'node:crypto'

// Postgres keeps each prepared statement, and its plan, in every connection that ran it, until the
// connection closes. Plans take about 150 to 330 bytes per character of their text, so the texts'
// total length is what bounds that memory: at most about 6 MB per connection. Only a text that keeps
// coming back is prepared; past a limit, texts run as they do with this off.
export const PREPARED_TEXT_MAX_CHARS = 2_000
export const PREPARED_TOTAL_MAX_CHARS = 25_000
export const PREPARED_STATEMENTS_MAX = 200
const USES_BEFORE_PREPARING = 20
const COUNTED_TEXTS_MAX = 2_000

const PREPARABLE = /^\s*(select|with|insert|update|delete)\b/i
// Every column of a table (`SELECT *`, `t.*`, `RETURNING *`), told from `count(*)` and `a * b`. A
// column added while such a statement is prepared makes Postgres refuse to run it.
const READS_EVERY_COLUMN = /(\b(select|all|distinct|returning)|[,.)])\s*\*/i

// What a prepared statement fails with once a column it uses changed type: Postgres refuses the plan
// (0A000), or still reads a parameter as the old type, so finds no operator or assignment for it
// (42883, 42804) or can't read its value (22P02, 22P03, 22003, 22007, 22008). A caller's own bad
// value gives those last ones too.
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
  private totalChars = 0
  private forgotten = 0
  private preparedRuns = 0
  private otherRuns = 0
  private reruns = 0

  constructor(private readonly plannedWithValues?: (text: string) => boolean) {}

  // What it did since the last report, and what it holds now.
  report() {
    const report = {
      remembered: this.names.size - this.forgotten,
      characters: this.totalChars,
      forgotten: this.forgotten,
      preparedRuns: this.preparedRuns,
      otherRuns: this.otherRuns,
      reruns: this.reruns
    }
    this.preparedRuns = this.otherRuns = this.reruns = 0
    return report
  }

  nameFor(text: string, params: readonly unknown[]): string | undefined {
    const name = this.chooseName(text, params)
    if (name === undefined) {
      this.otherRuns++
    } else {
      this.preparedRuns++
    }
    return name
  }

  private chooseName(text: string, params: readonly unknown[]): string | undefined {
    const known = this.names.get(text)
    if (known !== undefined) {
      return known ?? undefined
    }
    if (
      params.length === 0 ||
      text.length > PREPARED_TEXT_MAX_CHARS ||
      this.totalChars + text.length > PREPARED_TOTAL_MAX_CHARS ||
      this.names.size >= PREPARED_STATEMENTS_MAX
    ) {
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
    if (
      !PREPARABLE.test(text) ||
      READS_EVERY_COLUMN.test(text) ||
      this.plannedWithValues?.(text)
    ) {
      return undefined
    }
    const name = `orca_${createHash('sha256').update(text).digest('hex').slice(0, 40)}`
    this.names.set(text, name)
    this.totalChars += text.length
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

  countRerun(): void {
    this.reruns++
  }

  // It went better unprepared, so a table change it was, not the caller's own mistake. Its characters
  // stay counted: connections that hold it keep it.
  retire(error: Error): void {
    const text = this.suspects.get(error)
    if (text !== undefined && this.names.get(text)) {
      this.names.set(text, null)
      this.forgotten++
    }
  }

  // The caller took the failure back to a savepoint and went on, so nothing runs again to tell why it
  // failed. A bad value is the caller's own; any other failure of a text that worked is a table change.
  recovered(error: Error): void {
    if (!String(Reflect.get(error, 'code')).startsWith('22')) {
      this.retire(error)
    }
  }
}
