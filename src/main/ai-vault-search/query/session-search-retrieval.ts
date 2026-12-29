import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionSearchRoute, SessionSearchScope } from './session-search-engine-types'
import type { SessionSearchFrozenHit } from './session-search-ranked-cursor'
import { SessionSearchCursorError } from './session-search-page-cursor'
import { readIndexGeneration } from '../storage/session-search-index-generation'
import type { RankedSession, MessageRow, SessionRow } from './session-search-hit-ranking'
import {
  planSessionSearchQuery,
  type SessionSearchMatchExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'
import { innerWordsExpression, writesInnerWords } from './session-search-inner-words'
import { runSearchLooks, type SearchRoutes } from './session-search-retrieval-look'
import type { SessionRowFilter } from './session-search-row-filter'
import {
  SessionSearchTypoRepair,
  SessionSearchVocabularyBudget
} from './session-search-typo-repair'
import { SessionSearchPostings, SESSION_SEARCH_MESSAGE_CANDIDATES } from './session-search-postings'

const RECENT_PAGE_ROWS = 512
// Leave SQLite parameter capacity for filter values as well as session IDs.
const SESSION_ID_BATCH = 500
const RECENT_SCAN_FACTOR = 20

// BM25 column order: user, assistant, tool, identifiers.
const FULL_WEIGHTS = '3.0, 2.0, 1.0, 1.0'
const CONVERSATION_WEIGHTS = '3.0, 2.0, 0.0, 0.0'
const CONVERSATION_CJK_WEIGHTS = '3.0, 2.0, 0.0, 1.0'

// Keep SQL text stable for statement-cache reuse.
export const SESSION_COLUMN_LIST = (
  [
    'id',
    'agent',
    'session_id',
    'file_path',
    'codex_home',
    'title',
    'cwd',
    'cwd_key',
    'branch',
    'created_at',
    'updated_at',
    'subagent_source',
    'message_count',
    'resume_command',
    'content_hash',
    'content_hash_count'
  ] as const satisfies readonly (keyof SessionRow | 'cwd_key' | 'created_at')[]
).join(', ')

export type RetrievalScope = {
  scope: SessionSearchScope
  sort: 'relevance' | 'newest'
  filter: SessionRowFilter
  /** Apply the sidebar’s repo:/path: predicates after SQL filtering to preserve query semantics. */
  matchesOperators: (session: Pick<SessionRow, 'cwd' | 'file_path'>) => boolean
  /** Session candidates before final ranking and pagination. */
  candidateLimit: number
}

export type Retrieved = {
  sessions: SessionRow[]
  rows: MessageRow[]
  incomplete: boolean
  route: SessionSearchRoute
  /** Effective retrieval plan, including repairs, used to highlight snippets. */
  plan: SessionSearchQueryPlan
  repairedTerms?: string[]
}

export function scopedWeights(scope: SessionSearchScope, cjk = false): string {
  if (scope === 'all') {
    return FULL_WEIGHTS
  }
  return cjk ? CONVERSATION_CJK_WEIGHTS : CONVERSATION_WEIGHTS
}

export class SessionSearchRetrieval {
  private readonly typoRepair: SessionSearchTypoRepair

  constructor(private readonly db: SyncDatabase) {
    this.typoRepair = new SessionSearchTypoRepair(db)
  }

  /** Preserve original OR hits before spending the remaining allowance on optional repair. */
  run(plan: SessionSearchQueryPlan, scope: RetrievalScope): Retrieved {
    let incomplete = false
    const sessionCache = new Map<number, SessionRow | null>()
    const acceptsSession = (id: number): boolean => {
      if (!sessionCache.has(id)) {
        sessionCache.set(id, this.loadSessions([id], scope)[0] ?? null)
      }
      return sessionCache.get(id) !== null
    }
    const postings = new SessionSearchPostings(this.db, scope.scope, acceptsSession)
    const match = (expression: SessionSearchMatchExpression): MessageRow[] => {
      const rows = this.match(expression, scope, postings)
      incomplete ||= rows.length >= SESSION_SEARCH_MESSAGE_CANDIDATES
      return rows
    }
    // Their own allowances, so these wider looks never take rows from the other routes.
    const innerPostings = new SessionSearchPostings(this.db, 'all', acceptsSession)
    const endPostings = new SessionSearchPostings(this.db, 'all', acceptsSession)
    const allScope: RetrievalScope = {
      scope: 'all',
      sort: scope.sort,
      filter: scope.filter,
      matchesOperators: scope.matchesOperators,
      candidateLimit: scope.candidateLimit
    }
    const matchWider = (expression: string, allowance: SessionSearchPostings): MessageRow[] => {
      const rows = this.match(
        { match: expression, scoped: expression, cjk: false },
        allScope,
        allowance
      )
      incomplete ||= allowance.exhausted || rows.length >= SESSION_SEARCH_MESSAGE_CANDIDATES
      return rows
    }
    const matchInner = (words: readonly string[]): MessageRow[] => {
      const expression = innerWordsExpression(words, scope.scope)
      if (expression === null) {
        return []
      }
      const writesThem = writesInnerWords(this.db, words)
      return matchWider(expression, innerPostings).filter((row) => writesThem(row.rowid))
    }
    const matchBeyond = (found: string, wider: string): MessageRow[] => {
      return matchWider(`(${wider}) NOT (${found})`, endPostings)
    }
    const routes: SearchRoutes = { match, matchInner, matchBeyond }
    const sessionsFor = (rows: MessageRow[]): SessionRow[] =>
      [...new Set(rows.map((row) => row.session_row_id))].flatMap(
        (id) => sessionCache.get(id) ?? []
      )
    const original = runSearchLooks(plan, routes, scope.scope)
    const vocabulary = new SessionSearchVocabularyBudget()
    // A look that used up its allowance must not make a written word seem missing.
    const spellingEnds = new SessionSearchPostings(this.db, 'all', acceptsSession)
    const repaired = original.written
      ? null
      : this.repair(plan, scope.scope, postings, spellingEnds, vocabulary)
    const attempted = repaired ? runSearchLooks(repaired, routes, scope.scope) : null
    const successfulRepair = attempted && attempted.rows.length > 0 ? repaired : null
    const found = successfulRepair && attempted ? attempted : original
    return {
      sessions: sessionsFor(found.rows),
      rows: found.rows,
      incomplete: incomplete || postings.exhausted || vocabulary.exhausted,
      route: successfulRepair ? `typo+${found.route}` : found.route,
      plan: successfulRepair ?? plan,
      ...(successfulRepair ? { repairedTerms: successfulRepair.body } : {})
    }
  }

  /** Page until enough JS-filtered operator matches are found, or the scan ceiling is reached. */
  recent(scope: RetrievalScope): { sessions: SessionRow[]; incomplete: boolean } {
    const { conditions, values } = scope.filter
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    const page = this.db.prepare(
      `SELECT ${SESSION_COLUMN_LIST} FROM sessions ${where}
       ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`
    )
    const ceiling = scope.candidateLimit * RECENT_SCAN_FACTOR
    const sessions: SessionRow[] = []
    let scanned = 0
    // Reaching the scan ceiling is incomplete even when no operator matches were found.
    let incomplete = false
    while (sessions.length < scope.candidateLimit) {
      if (scanned >= ceiling) {
        incomplete = true
        break
      }
      const rows = page.all(...values, RECENT_PAGE_ROWS, scanned) as SessionRow[]
      if (rows.length === 0) {
        break
      }
      scanned += rows.length
      for (const row of rows) {
        if (sessions.length < scope.candidateLimit && scope.matchesOperators(row)) {
          sessions.push(row)
        }
      }
    }
    return { sessions, incomplete: incomplete || sessions.length >= scope.candidateLimit }
  }

  /** Hydrate only the frozen slice; reapply scope and message ownership to untrusted cursor IDs. */
  hydrate(hits: readonly SessionSearchFrozenHit[], scope: RetrievalScope): RankedSession[] {
    const sessions = new Map(
      this.loadSessions(
        hits.map((hit) => hit.s),
        scope
      ).map((row) => [row.id, row])
    )
    const ids = hits.flatMap((hit) => (hit.m === null ? [] : [hit.m]))
    const messages = new Map<number, MessageRow>()
    if (ids.length) {
      const rows = this.db
        .prepare(`SELECT id AS rowid, session_row_id, role, ts FROM messages
        WHERE id IN (${ids.map(() => '?').join(',')}) AND role != 'tool'`)
        .all(...ids)
      for (const row of rows) {
        messages.set(Number(row.rowid), {
          rowid: Number(row.rowid),
          session_row_id: Number(row.session_row_id),
          role: String(row.role),
          ts: typeof row.ts === 'string' ? row.ts : null,
          score: 0
        })
      }
    }
    return hits.map((hit) => {
      const session = sessions.get(hit.s)
      const message = hit.m === null ? null : messages.get(hit.m)
      if (!session || message === undefined || (message && message.session_row_id !== hit.s)) {
        throw new SessionSearchCursorError('malformed', readIndexGeneration(this.db))
      }
      return { session, message, score: hit.score, duplicateCount: hit.d }
    })
  }

  /** Bound SQL parameters independently of the configurable candidate limit. */
  private loadSessions(ids: readonly number[], scope: RetrievalScope): SessionRow[] {
    const rows: SessionRow[] = []
    const { conditions: predicates, values } = scope.filter.candidate
    for (let start = 0; start < ids.length; start += SESSION_ID_BATCH) {
      const batch = ids.slice(start, start + SESSION_ID_BATCH)
      const conditions = [`id IN (${batch.map(() => '?').join(',')})`, ...predicates]
      const sessionRows = this.db
        .prepare(`SELECT ${SESSION_COLUMN_LIST} FROM sessions WHERE ${conditions.join(' AND ')}`)
        .all(...batch, ...values)
        .filter((row) =>
          scope.filter.matchesScope(typeof row.cwd_key === 'string' ? row.cwd_key : null)
        )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The selected columns match the private sessions schema defining SessionRow.
      rows.push(...(sessionRows as SessionRow[]))
    }
    return rows.filter((row) => scope.matchesOperators(row))
  }

  private repair(
    plan: SessionSearchQueryPlan,
    scope: SessionSearchScope,
    postings: SessionSearchPostings,
    endPostings: SessionSearchPostings,
    vocabulary: SessionSearchVocabularyBudget
  ): SessionSearchQueryPlan | null {
    const typoRepair = this.typoRepair
    let changed = false
    // Repair body terms but replan the full phrase so indexed stop words remain adjacent.
    const repairable = new Set(plan.body.map((term) => term.toLowerCase()))
    const phrase = plan.phrase.map((token) => {
      if (!repairable.has(token.toLowerCase())) {
        return token
      }
      // Tool-only vocabulary must neither suppress nor supply a conversation-scoped repair.
      const fix = typoRepair.correct(token, scope, postings, endPostings, vocabulary)
      if (fix && fix !== token.toLowerCase()) {
        changed = true
        return fix
      }
      return token
    })
    // Preserve literal mode after repair so corrected terms cannot turn into discarded stop words.
    return changed ? planSessionSearchQuery(phrase.join(' '), plan.literal) : null
  }

  private match(
    expression: SessionSearchMatchExpression,
    scope: RetrievalScope,
    postings: SessionSearchPostings
  ): MessageRow[] {
    const rows: MessageRow[] = []
    // Share the default column filter with spelling probes; only CJK expands it.
    const filter = expression.cjk ? expression.scoped : undefined
    for (const row of postings.matching(expression.match, filter)) {
      rows.push(row)
      if (rows.length >= SESSION_SEARCH_MESSAGE_CANDIDATES) {
        break
      }
    }
    if (!rows.length) {
      return []
    }
    const admitted = new Map(rows.map((row) => [row.rowid, row]))
    const ids = [...admitted.keys()]
    // Why: one range cursor retains BM25's corpus statistics across all admitted rows.
    const scores = this.db
      .prepare(`SELECT rowid, -bm25(messages_fts, ${scopedWeights(scope.scope, expression.cjk)}) AS score
        FROM messages_fts WHERE messages_fts MATCH ?
        AND rowid >= CAST(? AS INTEGER) AND rowid <= CAST(? AS INTEGER)`)
      .iterate(expression.scoped, Math.min(...ids), Math.max(...ids))
    for (const score of scores) {
      const row = admitted.get(Number(score.rowid))
      if (row) {
        row.score = Number(score.score)
      }
    }
    return rows
  }
}
