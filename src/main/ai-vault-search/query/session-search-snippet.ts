import type SyncDatabase from '../../sqlite/sync-database'
import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import { identifierShadowTerms } from '../storage/session-search-identifier-split'
import {
  indexTokens,
  orExpression,
  phraseExpression,
  scopedExpression,
  type SessionSearchQueryPlan
} from './session-search-query-planner'
import {
  anySentenceEndExpression,
  everyWordExpression,
  sentenceEndExpression
} from './session-search-inner-words'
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

type RenderedSnippet = SessionSearchSnippet & { highlighted?: boolean }
type MatchedSnippet = RenderedSnippet & { identifiersOnly?: boolean }

export const EMPTY_SNIPPET: SessionSearchSnippet = { text: '', truncated: false }

/** Use the effective retrieval expression so phrase and typo-repaired highlights match the hit. */
export function sessionSearchSnippet(
  db: SyncDatabase,
  scope: SessionSearchScope,
  rowid: number,
  plan: SessionSearchQueryPlan,
  route: SessionSearchRoute
): SessionSearchSnippet {
  const matched = matchedSnippet(db, scope, rowid, routeExpression(plan, route))
  if (!matched.identifiersOnly) {
    return matched
  }
  const tokens = proseTokensHolding(db, rowid, plan.terms)
  const prose = matchedSnippet(db, scope, rowid, orExpression(tokens))
  // The text can hold literal brackets, so ask the renderer whether a highlight fitted.
  return prose.highlighted ? prose : matched
}

/** Words as written, such as "login." or a path, with split pieces matching the most terms. */
function proseTokensHolding(db: SyncDatabase, rowid: number, terms: readonly string[]): string[] {
  const row = db
    .prepare('SELECT user_text, assistant_text, tool_text FROM messages_fts WHERE rowid = ?')
    .get(rowid)
  // The index matches without accents, and split pieces have none.
  const wanted = terms.map((term) => term.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())
  let tokens: string[] = []
  let most = 1
  for (const token of new Set(indexTokens(Object.values(row ?? {}).join(' ')))) {
    const lowered = token.toLowerCase()
    const held = wanted.filter((term) => lowered.includes(term))
    if (held.length < most || !identifierShadowTerms(token).some((piece) => held.includes(piece))) {
      continue
    }
    if (held.length > most) {
      most = held.length
      tokens = []
    }
    tokens.push(token)
  }
  // One snippet cannot show more matches than it has tokens.
  return tokens.slice(0, SNIPPET_TOKENS)
}

function matchedSnippet(
  db: SyncDatabase,
  scope: SessionSearchScope,
  rowid: number,
  expression: string
): MatchedSnippet {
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
      .get(scopedExpression(scope, expression), rowid)
    if (!isSnippetRow(row)) {
      return EMPTY_SNIPPET
    }
    const index = columns.findIndex(
      (_column, at) => row[`c${at}`] !== undefined && row[`c${at}`] !== row[`p${at}`]
    )
    if (index === -1) {
      return EMPTY_SNIPPET
    }
    const pieces = splitMarks(row[`c${index}`]!, row[`p${index}`]!)
    return pieces === null
      ? EMPTY_SNIPPET
      : { ...renderSnippet(pieces), identifiersOnly: columns[index] === -1 }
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
    return `${phraseExpression(plan.phrase)} OR ${sentenceEndExpression(plan.phrase)}`
  }
  if (route.endsWith('and')) {
    return everyWordExpression(plan.phrase)
  }
  return `${orExpression(plan.terms)} OR ${anySentenceEndExpression(plan.terms)}`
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
  return snippet.text ? snippet : sessionSearchSnippet(db, 'all', rowid, plan, 'or')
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
function renderSnippet(pieces: SnippetPiece[]): RenderedSnippet {
  let text = ''
  let highlighted = false
  let shown = 0
  let openedAt: number | null = null
  for (const piece of pieces) {
    if (piece.kind === 'mark') {
      const open = piece.value === MARK_OPEN
      openedAt = open ? text.length : null
      highlighted ||= !open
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
    return {
      text: openedAt === null ? text : text.slice(0, openedAt),
      truncated: true,
      highlighted
    }
  }
  return { text, truncated: false, highlighted }
}
