import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionSearchScope } from './session-search-engine-types'
import type { MessageRow } from './session-search-hit-ranking'
import { scopedExpression } from './session-search-query-planner'

const EXAMINED_POSTINGS_LIMIT = 10_000
export const SESSION_SEARCH_MESSAGE_CANDIDATES = 2000

type PostingWindow = {
  rows: MessageRow[]
  after: number | null
  complete: boolean
}

export type SessionSearchFtsTable = 'messages_fts' | 'messages_cjk_fts'

/** One request shares its index work across retrieval routes and spelling probes. */
export class SessionSearchPostings {
  private remaining = EXAMINED_POSTINGS_LIMIT
  private readonly windows = new Map<string, PostingWindow>()
  exhausted = false

  constructor(
    private readonly db: SyncDatabase,
    private readonly scope: SessionSearchScope,
    private readonly acceptsSession: (id: number) => boolean = () => true
  ) {}

  private examinePosting(): boolean {
    // The first row beyond the shared budget is the request's only exhaustion probe.
    if (this.remaining === 0) {
      this.exhausted = true
      return false
    }
    this.remaining--
    return true
  }

  *matching(
    expression: string,
    table: SessionSearchFtsTable = 'messages_fts'
  ): Generator<MessageRow> {
    const cacheKey = `${table}\0${expression}`
    let window = this.windows.get(cacheKey)
    if (!window) {
      window = { rows: [], after: null, complete: false }
      this.windows.set(cacheKey, window)
    }
    // Why: an own-term probe and its later retrieval must share the already-examined window.
    yield* window.rows
    if (window.complete || this.exhausted) {
      return
    }
    // Why: LEFT JOINs keep tool and orphaned postings, so every posting spends the budget.
    const statement = this.db.prepare(
      `SELECT ${table}.rowid, s.id AS session_row_id, m.role, m.ts FROM ${table}
       LEFT JOIN messages m ON m.id = ${table}.rowid AND m.role != 'tool'
       LEFT JOIN sessions s ON s.id = m.session_row_id
       WHERE ${table} MATCH ?
       ${window.after === null ? '' : `AND ${table}.rowid < CAST(? AS INTEGER)`}
       ORDER BY ${table}.rowid DESC`
    )
    const values = window.after === null ? [expression] : [expression, window.after]
    const scoped =
      table === 'messages_fts'
        ? this.db.prepare(
            'SELECT rowid FROM messages_fts WHERE messages_fts MATCH ? AND rowid IN (SELECT ?)'
          )
        : null
    for (const posting of statement.iterate(...values)) {
      if (!this.examinePosting()) {
        return
      }
      window.after = Number(posting.rowid)
      if (posting.session_row_id === null || !this.acceptsSession(Number(posting.session_row_id))) {
        continue
      }
      if (
        scoped !== null &&
        this.scope === 'conversation' &&
        !scoped.get(scopedExpression(this.scope, expression), window.after)
      ) {
        continue
      }
      const match: MessageRow = {
        rowid: window.after,
        session_row_id: Number(posting.session_row_id),
        role: String(posting.role),
        ts: typeof posting.ts === 'string' ? posting.ts : null,
        score: 0
      }
      window.rows.push(match)
      yield match
    }
    window.complete = true
  }
}
