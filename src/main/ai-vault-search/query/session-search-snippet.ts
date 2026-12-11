import type SyncDatabase from '../../sqlite/sync-database'
import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import {
  andMatchExpression,
  orMatchExpression,
  phraseMatchExpression,
  type SessionSearchMatchExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'
import type { SessionSearchRoute, SessionSearchScope } from './session-search-engine-types'
import { hasCjk, stripCjkTokenSeparator } from '../storage/session-search-cjk'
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
      .get(expr.scoped, rowid)
    if (!isSnippetRow(row)) {
      return EMPTY_SNIPPET
    }
    const proseIndex = [0, 1, 2].findIndex(
      (_column, at) => row[`c${at}`] !== undefined && row[`c${at}`] !== row[`p${at}`]
    )
    if (terms.some(hasCjk)) {
      const cjkSnippet = readProseSnippet(db, scope, rowid, terms, proseIndex)
      if (cjkSnippet) {
        return cjkSnippet
      }
    }
    const index =
      proseIndex !== -1 ? proseIndex : row.c3 !== undefined && row.c3 !== row.p3 ? 3 : -1
    if (index === -1) {
      return EMPTY_SNIPPET
    }
    const pieces = splitMarks(row[`c${index}`]!, row[`p${index}`]!)
    if (pieces === null) {
      return EMPTY_SNIPPET
    }
    const cleaned =
      columns[index] === -1
        ? pieces.map((piece) =>
            piece.kind === 'text' ? { ...piece, value: stripCjkTokenSeparator(piece.value) } : piece
          )
        : pieces
    return renderSnippet(cleaned)
  } catch {
    return EMPTY_SNIPPET
  }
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
      `SELECT f.user_text, f.assistant_text, f.tool_text
       FROM messages_fts f
       JOIN messages m ON m.id = f.rowid
       JOIN sessions s ON s.id = m.session_row_id
       WHERE f.rowid = ?`
    )
    .get(rowid)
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
    const snippet = buildCjkProseSnippet(field, terms, SNIPPET_MAX_CHARS)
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
  return route.endsWith('phrase') || route.endsWith('and') ? plan.phrase : plan.terms
}

function routeMatchExpression(
  plan: SessionSearchQueryPlan,
  route: SessionSearchRoute,
  scope: SessionSearchScope
): SessionSearchMatchExpression {
  if (route.endsWith('phrase')) {
    return phraseMatchExpression(plan.phrase, scope)
  }
  if (route.endsWith('and')) {
    return andMatchExpression(plan.phrase, scope)
  }
  return orMatchExpression(plan.terms, scope)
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
