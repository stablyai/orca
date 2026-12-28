import type SyncDatabase from '../../sqlite/sync-database'
import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import {
  orMatchExpression,
  phraseMatchExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'
import {
  anySentenceEndExpression,
  everyWordExpression,
  sentenceEndExpression,
  withoutSentenceEnd
} from './session-search-inner-words'
import type { SessionSearchRoute, SessionSearchScope } from './session-search-engine-types'
import {
  CJK_EDGE_SUFFIX_LENGTH,
  CJK_TOKEN_SEPARATOR,
  completeCjkProse,
  hasCjk
} from '../storage/session-search-cjk'
import { buildCjkProseSnippet } from './session-search-cjk-snippet'

// Private markers avoid treating literal transcript brackets as highlights.
const MARK_OPEN = '\uE000'
const MARK_CLOSE = '\uE001'

const SNIPPET_TOKENS = 12
// A single FTS5 token can exceed the snippet’s character budget.
const SNIPPET_MAX_CHARS = 512

export type SessionSearchSnippet = {
  text: string
  truncated: boolean
}

export const EMPTY_SNIPPET: SessionSearchSnippet = { text: '', truncated: false }

/** Use the effective retrieval expression so phrase and typo-repaired highlights match the hit. */
export function sessionSearchSnippet(
  db: SyncDatabase,
  scope: SessionSearchScope,
  rowid: number,
  plan: SessionSearchQueryPlan,
  route: SessionSearchRoute
): SessionSearchSnippet {
  // Prefer prose over identifier fragments; -1 covers shadow-only matches.
  // The MATCH expression already restricts columns to the requested scope.
  const columns = [0, 1, 2, -1]
  const expr = routeMatchExpression(plan, route, scope)
  const terms = routeTerms(plan, route)
  // Compare marked and plain renderings so content cannot pose as a highlight.
  const select = columns
    .flatMap((column, index) => [
      `snippet(messages_fts, ${column}, '${MARK_OPEN}', '${MARK_CLOSE}', '…', ${SNIPPET_TOKENS}) AS c${index}`,
      `snippet(messages_fts, ${column}, '', '', '…', ${SNIPPET_TOKENS}) AS p${index}`
    ])
    .join(', ')
  try {
    // FTS5 needs a subselect to honor the bound rowid alongside MATCH.
    // A purge can leave orphaned messages between reads; require a live session.
    const row = db
      .prepare(
        `SELECT ${select} FROM messages_fts
         JOIN messages m ON m.id = messages_fts.rowid
         JOIN sessions s ON s.id = m.session_row_id
         WHERE messages_fts MATCH ? AND messages_fts.rowid IN (SELECT ?)`
      )
      .get(expr, rowid)
    if (!isSnippetRow(row)) {
      // Inner identifier hits need not match the full FTS phrase. Keep the original prose scope.
      return terms.some(hasCjk)
        ? (readProseSnippet(db, scope, rowid, terms, -1) ?? EMPTY_SNIPPET)
        : EMPTY_SNIPPET
    }
    const proseIndex = [0, 1, 2].findIndex(
      (_column, at) => row[`c${at}`] !== undefined && row[`c${at}`] !== row[`p${at}`]
    )
    const shadowOnly = proseIndex === -1 && row.c3 !== undefined && row.c3 !== row.p3
    // An ASCII query can hit a mixed token such as 用react写 only in the shadow column.
    if (terms.some(hasCjk) || (shadowOnly && hasCjk(row.p3!))) {
      const cjkSnippet = readProseSnippet(db, scope, rowid, terms, proseIndex)
      if (cjkSnippet) {
        return cjkSnippet
      }
    }
    if (proseIndex === -1 && !shadowOnly) {
      return EMPTY_SNIPPET
    }
    const index = shadowOnly ? 3 : proseIndex
    // Camel-case fragments may have no prose match. Keep only the identifier prefix
    // before the first barrier, never the overlapping bigrams from the search index.
    const marked = shadowOnly ? identifierPrefix(row.c3!) : row[`c${index}`]!
    const plain = shadowOnly ? identifierPrefix(row.p3!) : row[`p${index}`]!
    if (marked === plain || (shadowOnly && hasCjk(plain))) {
      return EMPTY_SNIPPET
    }
    const pieces = splitMarks(marked, plain)
    return pieces ? renderSnippet(pieces) : EMPTY_SNIPPET
  } catch {
    return EMPTY_SNIPPET
  }
}

function identifierPrefix(snippet: string): string {
  const barrier = snippet.indexOf(CJK_TOKEN_SEPARATOR)
  return barrier === -1 ? snippet : snippet.slice(0, barrier).trimEnd()
}

function readProseSnippet(
  db: SyncDatabase,
  scope: SessionSearchScope,
  rowid: number,
  terms: readonly string[],
  preferredIndex: number
): SessionSearchSnippet | null {
  const row = db
    .prepare(
      `SELECT f.user_text, f.assistant_text, f.tool_text, substr(f.identifiers, ?) AS edge
       FROM messages_fts f
       JOIN messages m ON m.id = f.rowid
       JOIN sessions s ON s.id = m.session_row_id
       WHERE f.rowid = ?`
    )
    .get(-CJK_EDGE_SUFFIX_LENGTH, rowid)
  if (!isSnippetRow(row)) {
    return null
  }
  const fields =
    scope === 'all'
      ? [row.user_text, row.assistant_text, row.tool_text]
      : [row.user_text, row.assistant_text]
  const ordered =
    preferredIndex >= 0 && preferredIndex < fields.length
      ? [fields[preferredIndex]!, ...fields.filter((_value, idx) => idx !== preferredIndex)]
      : fields
  for (const field of ordered) {
    if (!field) {
      continue
    }
    const snippet = buildCjkProseSnippet(
      completeCjkProse(field, row.edge!),
      terms,
      SNIPPET_MAX_CHARS
    )
    if (snippet) {
      return snippet
    }
  }
  return null
}

function isSnippetRow(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((column) => typeof column === 'string')
  )
}

function routeTerms(plan: SessionSearchQueryPlan, route: SessionSearchRoute): readonly string[] {
  const terms = route.endsWith('phrase') || route.endsWith('and') ? plan.phrase : plan.terms
  return terms.flatMap((term) => (term.endsWith('.') ? [term, withoutSentenceEnd(term)] : [term]))
}

function routeMatchExpression(
  plan: SessionSearchQueryPlan,
  route: SessionSearchRoute,
  scope: SessionSearchScope
): string {
  if (route.endsWith('phrase')) {
    const phrase = phraseMatchExpression(plan.phrase, scope).scoped
    return `${phrase} OR ${sentenceEndExpression(plan.phrase, scope).scoped}`
  }
  if (route.endsWith('and')) {
    return everyWordExpression(plan.phrase, scope)
  }
  const or = orMatchExpression(plan.terms, scope)
  return `${or.scoped} OR ${anySentenceEndExpression(plan.terms, scope)}`
}

/** A word found inside a longer one has no match of its own, so its pieces are marked instead. */
export function sessionSearchHitSnippet(
  db: SyncDatabase,
  scope: SessionSearchScope,
  rowid: number,
  plan: SessionSearchQueryPlan,
  route: SessionSearchRoute
): SessionSearchSnippet {
  const snippet = sessionSearchSnippet(db, scope, rowid, plan, route)
  if (snippet.text || routeTerms(plan, route).some(hasCjk)) {
    return snippet
  }
  return sessionSearchSnippet(db, 'all', rowid, plan, 'or')
}

type SnippetPiece = { kind: 'text'; value: string } | { kind: 'mark'; value: string }

/** Compare against plain text to preserve literal private-use glyphs; reject unexplained differences. */
function splitMarks(marked: string, plain: string): SnippetPiece[] | null {
  const pieces: SnippetPiece[] = []
  const rest = [...plain]
  let at = 0
  let run = ''
  for (const point of marked) {
    if (point === rest[at]) {
      run += point
      at++
      continue
    }
    if (point !== MARK_OPEN && point !== MARK_CLOSE) {
      return null
    }
    pieces.push({ kind: 'text', value: run }, { kind: 'mark', value: point })
    run = ''
  }
  if (at !== rest.length) {
    return null
  }
  pieces.push({ kind: 'text', value: run })
  return pieces
}

/** Count content code points only and discard any highlight crossing the character ceiling. */
function renderSnippet(pieces: SnippetPiece[]): SessionSearchSnippet {
  let text = ''
  let shown = 0
  let openedAt: number | null = null
  for (const piece of pieces) {
    if (piece.kind === 'mark') {
      const open = piece.value === MARK_OPEN
      openedAt = open ? text.length : null
      text += open ? SESSION_SEARCH_SNIPPET_MARK_OPEN : SESSION_SEARCH_SNIPPET_MARK_CLOSE
      continue
    }
    const points = [...piece.value]
    if (shown + points.length <= SNIPPET_MAX_CHARS) {
      shown += points.length
      text += piece.value
      continue
    }
    text += points.slice(0, SNIPPET_MAX_CHARS - shown).join('')
    return { text: openedAt === null ? text : text.slice(0, openedAt), truncated: true }
  }
  return { text, truncated: false }
}
