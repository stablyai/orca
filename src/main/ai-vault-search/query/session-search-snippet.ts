import type SyncDatabase from '../../sqlite/sync-database'
import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import {
  andExpression,
  orExpression,
  phraseExpression,
  scopedExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'
import type { SessionSearchRoute, SessionSearchScope } from './session-search-engine-types'
import { CJK_SHADOW_SEPARATOR, hasCjk } from '../storage/session-search-cjk'

// Private markers avoid treating literal transcript brackets as highlights.
const MARK_OPEN = '\uE000'
const MARK_CLOSE = '\uE001'

const SNIPPET_TOKENS = 12
// A single FTS5 token can exceed the snippet’s character budget.
const SNIPPET_MAX_CHARS = 512
const PROSE_CONTEXT_POINTS = 32
const PROSE_WINDOW_POINTS = 140
// Cursor plans are untrusted; bound the highlight alternation.
const MAX_HIGHLIGHT_TERMS = 16
const MAX_HIGHLIGHT_POINTS = 64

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
      .get(scopedExpression(scope, routeExpression(plan, route)), rowid)
    if (!isSnippetRow(row)) {
      return EMPTY_SNIPPET
    }
    const index = columns.findIndex(
      (_column, at) => row[`c${at}`] !== undefined && row[`c${at}`] !== row[`p${at}`]
    )
    if (index === -1) {
      return EMPTY_SNIPPET
    }
    // Only identifiers matched; on a CJK row that is spaced shadow letters, so show the prose.
    const terms = routeTerms(plan, route)
    const shadow = row.p3!
    if (
      index === 3 &&
      (hasCjk(shadow) || shadow.includes(CJK_SHADOW_SEPARATOR) || terms.some(hasCjk))
    ) {
      return proseSnippet(db, scope, rowid, terms)
    }
    const pieces = splitMarks(row[`c${index}`]!, row[`p${index}`]!)
    return pieces === null ? EMPTY_SNIPPET : renderSnippet(pieces)
  } catch {
    return EMPTY_SNIPPET
  }
}

function isSnippetRow(value: unknown): value is Record<string, string> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((column) => typeof column === 'string')
  )
}

function routeTerms(plan: SessionSearchQueryPlan, route: SessionSearchRoute): string[] {
  return route.endsWith('phrase') || route.endsWith('and') ? plan.phrase : plan.body
}

/** Highlight query terms in the row's prose; fall back to its opening so a hit is never blank. */
function proseSnippet(
  db: SyncDatabase,
  scope: SessionSearchScope,
  rowid: number,
  terms: readonly string[]
): SessionSearchSnippet {
  const row = db
    .prepare('SELECT user_text, assistant_text, tool_text FROM messages_fts WHERE rowid = ?')
    .get(rowid)
  const columns = [row?.user_text, row?.assistant_text, scope === 'all' ? row?.tool_text : null]
  const prose = columns.find((text): text is string => typeof text === 'string' && text !== '')
  if (prose === undefined) {
    return EMPTY_SNIPPET
  }
  const text = prose.normalize('NFC')
  const highlights = [
    ...new Set(
      terms.map((term) =>
        [...term.normalize('NFC').replaceAll(CJK_SHADOW_SEPARATOR, '')]
          .slice(0, MAX_HIGHLIGHT_POINTS)
          .join('')
      )
    )
  ]
    .filter((term) => term !== '')
    .sort((left, right) => right.length - left.length)
    .slice(0, MAX_HIGHLIGHT_TERMS)
  const matches =
    highlights.length === 0
      ? []
      : [...text.matchAll(new RegExp(highlights.map(escapeRegExp).join('|'), 'giu'))]
  const first = matches[0]?.index ?? 0
  // Count code points so astral CJK letters are never split.
  const start =
    first - Array.from(text.slice(0, first)).slice(-PROSE_CONTEXT_POINTS).join('').length
  const end = start + Array.from(text.slice(start)).slice(0, PROSE_WINDOW_POINTS).join('').length
  const pieces: SnippetPiece[] = [{ kind: 'text', value: start > 0 ? '…' : '' }]
  let at = start
  for (const match of matches) {
    const matchEnd = match.index + match[0].length
    if (match.index < at || matchEnd > end) {
      continue
    }
    pieces.push(
      { kind: 'text', value: text.slice(at, match.index) },
      { kind: 'mark', value: MARK_OPEN },
      { kind: 'text', value: match[0] },
      { kind: 'mark', value: MARK_CLOSE }
    )
    at = matchEnd
  }
  pieces.push({ kind: 'text', value: text.slice(at, end) + (end < text.length ? '…' : '') })
  return renderSnippet(pieces)
}

// `-` and `/` stay unescaped: the u flag rejects identity escapes outside a class.
function escapeRegExp(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function routeExpression(plan: SessionSearchQueryPlan, route: SessionSearchRoute): string {
  if (route.endsWith('phrase')) {
    return phraseExpression(plan.phrase)
  }
  if (route.endsWith('and')) {
    return andExpression(plan.phrase)
  }
  return orExpression(plan.terms)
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
