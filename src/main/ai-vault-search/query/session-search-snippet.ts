import type SyncDatabase from '../../sqlite/sync-database'
import { hasCjkText, splitMixedCjkToken } from '../storage/session-search-cjk-segmentation'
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
const CJK_SNIPPET_BEFORE = 48
const CJK_SNIPPET_WINDOW = 180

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
  if (plan.terms.some(hasCjkText)) {
    const cjkSnippet = buildCjkSourceSnippet(db, rowid, plan)
    if (cjkSnippet !== null) {
      return cjkSnippet
    }
  }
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
    const pieces = splitMarks(row[`c${index}`]!, row[`p${index}`]!)
    return pieces === null ? EMPTY_SNIPPET : renderSnippet(pieces)
  } catch {
    return EMPTY_SNIPPET
  }
}

function buildCjkSourceSnippet(
  db: SyncDatabase,
  rowid: number,
  plan: SessionSearchQueryPlan
): SessionSearchSnippet | null {
  const source = db
    .prepare(
      `SELECT messages_fts.user_text, messages_fts.assistant_text FROM messages_fts
       JOIN messages m ON m.id = messages_fts.rowid
       JOIN sessions s ON s.id = m.session_row_id
       WHERE messages_fts.rowid = ?`
    )
    .get(rowid)
  if (!source || typeof source !== 'object') {
    return null
  }
  const userText = typeof source.user_text === 'string' ? source.user_text : ''
  const assistantText = typeof source.assistant_text === 'string' ? source.assistant_text : ''
  const rawTerms = [...plan.phrase, ...plan.terms]
  const expanded: string[] = []
  for (const term of rawTerms) {
    if (term.length === 0) {
      continue
    }
    expanded.push(term)
    if (hasCjkText(term)) {
      const split = splitMixedCjkToken(term)
      expanded.push(...split.cjkRuns, ...split.nonCjkParts)
    }
  }
  const needles = [...new Set(expanded)].sort((left, right) => right.length - left.length)
  if (needles.length === 0) {
    return null
  }
  for (const text of [userText, assistantText]) {
    if (!text) {
      continue
    }
    const snippet = highlightSubstringWindow(text, needles)
    if (snippet !== null) {
      return snippet
    }
  }
  return null
}

/** Map folded UTF-16 offsets back to original offsets so expanding case folds (e.g. İ -> i̇) stay aligned. */
function lowercaseWithIndexMap(text: string): { lower: string; toOrig: number[] } {
  let lower = ''
  const toOrig: number[] = []
  let origOffset = 0
  for (const ch of text) {
    const folded = ch.toLowerCase()
    for (let i = 0; i < folded.length; i += 1) {
      toOrig.push(origOffset)
    }
    lower += folded
    origOffset += ch.length
  }
  toOrig.push(text.length)
  return { lower, toOrig }
}

function highlightSubstringWindow(
  text: string,
  needles: readonly string[]
): SessionSearchSnippet | null {
  const { lower: lowered, toOrig: textToOrig } = lowercaseWithIndexMap(text)
  const loweredNeedles = needles.map((needle) => needle.toLowerCase())
  let firstLowerIndex = -1
  let firstLowerLength = 0
  for (const needle of loweredNeedles) {
    const at = lowered.indexOf(needle)
    if (
      at !== -1 &&
      (firstLowerIndex === -1 ||
        at < firstLowerIndex ||
        (at === firstLowerIndex && needle.length > firstLowerLength))
    ) {
      firstLowerIndex = at
      firstLowerLength = needle.length
    }
  }
  if (firstLowerIndex === -1) {
    return null
  }
  const firstOrigIndex = textToOrig[firstLowerIndex]!
  const firstOrigEnd = textToOrig[firstLowerIndex + firstLowerLength]!
  // Slice on code-point boundaries around the first match.
  const prefixPoints = Array.from(text.slice(0, firstOrigIndex))
  const startPoint = Math.max(0, prefixPoints.length - CJK_SNIPPET_BEFORE)
  const allPoints = Array.from(text)
  const endPoint = Math.min(allPoints.length, startPoint + CJK_SNIPPET_WINDOW)
  const windowText = allPoints.slice(startPoint, endPoint).join('')
  const { lower: windowLower, toOrig: windowToOrig } = lowercaseWithIndexMap(windowText)
  const spans: { start: number; end: number }[] = []
  let cursor = 0
  while (cursor < windowLower.length) {
    let bestStart = -1
    let bestLength = 0
    for (const needle of loweredNeedles) {
      const at = windowLower.indexOf(needle, cursor)
      if (at === -1) {
        continue
      }
      if (bestStart === -1 || at < bestStart || (at === bestStart && needle.length > bestLength)) {
        bestStart = at
        bestLength = needle.length
      }
    }
    if (bestStart === -1) {
      break
    }
    const origStart = windowToOrig[bestStart]!
    const origEnd = windowToOrig[bestStart + bestLength]!
    if (origEnd > origStart) {
      spans.push({ start: origStart, end: origEnd })
    }
    cursor = bestStart + bestLength
  }
  // When a matched needle exceeds the snippet window, highlight its visible clipped prefix.
  if (spans.length === 0) {
    const windowOrigStart = allPoints.slice(0, startPoint).join('').length
    const clippedStart = Math.max(0, firstOrigIndex - windowOrigStart)
    const clippedEnd = Math.min(windowText.length, firstOrigEnd - windowOrigStart)
    if (clippedEnd > clippedStart) {
      spans.push({ start: clippedStart, end: clippedEnd })
    }
  }
  if (spans.length === 0) {
    return null
  }
  const pieces: SnippetPiece[] = []
  if (startPoint > 0) {
    pieces.push({ kind: 'text', value: '…' })
  }
  let pos = 0
  for (const span of spans) {
    if (span.start > pos) {
      pieces.push({ kind: 'text', value: windowText.slice(pos, span.start) })
    }
    pieces.push(
      { kind: 'mark', value: MARK_OPEN },
      { kind: 'text', value: windowText.slice(span.start, span.end) },
      { kind: 'mark', value: MARK_CLOSE }
    )
    pos = span.end
  }
  if (pos < windowText.length) {
    pieces.push({ kind: 'text', value: windowText.slice(pos) })
  }
  if (endPoint < allPoints.length) {
    pieces.push({ kind: 'text', value: '…' })
  }
  return renderSnippet(pieces)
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
