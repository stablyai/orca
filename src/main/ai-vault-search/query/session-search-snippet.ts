import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../../shared/text/surrogate-safe-text-slice'
import { cjkSnippetPattern, foldCjkSnippetText, hasCjk } from '../storage/session-search-cjk'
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
  // Compare marked and plain renderings so content cannot pose as a highlight.
  const select = columns
    .flatMap((column, index) => [
      `snippet(messages_fts, ${column}, '${MARK_OPEN}', '${MARK_CLOSE}', '…', ${SNIPPET_TOKENS}) AS c${index}`,
      `snippet(messages_fts, ${column}, '', '', '…', ${SNIPPET_TOKENS}) AS p${index}`
    ])
    .join(', ')
  try {
    const terms = route.endsWith('or') ? plan.terms : plan.phrase
    const cjk = terms.some(hasCjk)
    if (cjk) {
      const snippet = cjkSnippet(db, rowid, terms)
      if (snippet) {
        return snippet
      }
    }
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
      return cjk ? EMPTY_SNIPPET : (cjkSnippet(db, rowid, terms) ?? EMPTY_SNIPPET)
    }
    const index = columns.findIndex(
      (_column, at) => row[`c${at}`] !== undefined && row[`c${at}`] !== row[`p${at}`]
    )
    if (index === -1) {
      return EMPTY_SNIPPET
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

// The character index keeps no copy of transcript text. Highlight in the original message.
function cjkSnippet(
  db: SyncDatabase,
  rowid: number,
  terms: readonly string[]
): SessionSearchSnippet | null {
  const row = db
    .prepare(
      `SELECT f.user_text, f.assistant_text FROM messages_fts f
     JOIN messages m ON m.id = f.rowid AND m.role != 'tool'
     JOIN sessions s ON s.id = m.session_row_id WHERE f.rowid = ?`
    )
    .get(rowid)
  if (!isSnippetRow(row)) {
    return null
  }
  const text = (row.user_text || row.assistant_text || '').normalize('NFC')
  if (!hasCjk(text)) {
    return null
  }
  const pattern = cjkSnippetPattern(terms)
  const folded = foldCjkSnippetText(text)
  const cjk = terms.some(hasCjk)
  const anchor = folded.matchAll(pattern).find((m) => !cjk || hasCjk(m[0])) ?? pattern.exec(folded)
  if (!anchor) {
    return null
  }
  const budget = Math.max(0, SNIPPET_MAX_CHARS - anchor[0].length - 1)
  const before = sliceTailAtCodeUnitLimit(text.slice(0, anchor.index), Math.min(32, budget))
  const start = anchor.index - before.length
  const size = Math.max(140, before.length + anchor[0].length + 32)
  const end = start + sliceAtCodeUnitLimit(text.slice(start), size).length
  const pieces: SnippetPiece[] = []
  if (start && budget) {
    pieces.push({ kind: 'text', value: '…' })
  }
  let cursor = start
  pattern.lastIndex = start
  for (const match of folded.matchAll(pattern)) {
    const next = match.index + match[0].length
    if (next > end) {
      break
    }
    pieces.push(
      { kind: 'text', value: text.slice(cursor, match.index) },
      { kind: 'mark', value: MARK_OPEN },
      { kind: 'text', value: text.slice(match.index, next) },
      { kind: 'mark', value: MARK_CLOSE }
    )
    cursor = next
  }
  pieces.push({ kind: 'text', value: text.slice(cursor, end) + (end < text.length ? '…' : '') })
  return renderSnippet(pieces)
}
