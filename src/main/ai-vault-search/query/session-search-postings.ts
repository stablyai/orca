import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionSearchScope } from './session-search-engine-types'
import type { MessageRow } from './session-search-hit-ranking'
import { CJK_TOKEN_SEPARATOR } from '../storage/session-search-cjk'
import { scopedExpression } from './session-search-query-planner'

const CONVERSATION_WINDOW = 128
const MAX_NEARBY_GAP = 8
const EXAMINED_POSTINGS_LIMIT = 10_000
export const SESSION_SEARCH_MESSAGE_CANDIDATES = 2000

export type SessionSearchFtsTable = 'messages_fts' | 'messages_cjk_fts'

type PostingWindow = {
  rows: MessageRow[]
  after: number | null
  complete: boolean
}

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
    // Readers can open a pre-upgrade cache before the first new writer starts.
    if (
      table === 'messages_cjk_fts' &&
      (expression.includes(CJK_TOKEN_SEPARATOR) ||
        !this.db
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_cjk_fts'")
          .get())
    ) {
      return
    }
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
    const matchesConversation =
      this.scope === 'conversation' && table === 'messages_fts'
        ? this.conversationMatcher(expression)
        : null
    for (const posting of statement.iterate(...values)) {
      if (!this.examinePosting()) {
        return
      }
      window.after = Number(posting.rowid)
      if (posting.session_row_id === null || !this.acceptsSession(Number(posting.session_row_id))) {
        continue
      }
      if (matchesConversation && !matchesConversation(window.after)) {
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

  // Eligible IDs arrive in descending order. Share a bounded FTS seek only for nearby IDs.
  private conversationMatcher(expression: string): (id: number) => boolean {
    const point = this.db.prepare(
      'SELECT rowid FROM messages_fts WHERE messages_fts MATCH ? AND rowid IN (SELECT ?)'
    )
    const match = scopedExpression(this.scope, expression)
    let range: ReturnType<SyncDatabase['prepare']> | undefined
    let lower = Infinity
    let width = 1
    let previous = Infinity
    const hits = new Uint8Array(CONVERSATION_WINDOW)
    return (id) => {
      const gap = previous - id
      previous = id
      if (gap > MAX_NEARBY_GAP) {
        width = 1
        if (id < lower) {
          return !!point.get(match, id)
        }
      }
      if (id < lower) {
        range ??= this.db.prepare(
          `SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?
           AND rowid >= CAST(? AS INTEGER) AND rowid <= CAST(? AS INTEGER)`
        )
        // Grow only after repeated nearby probes so isolated pairs stay cheap.
        width = Math.min(CONVERSATION_WINDOW, width * 2)
        lower = Math.max(Number.MIN_SAFE_INTEGER, id - width + 1)
        hits.fill(0)
        for (const row of range.all(match, lower, id)) {
          hits[Number(row.rowid) - lower] = 1
        }
      }
      return hits[id - lower] === 1
    }
  }
}
