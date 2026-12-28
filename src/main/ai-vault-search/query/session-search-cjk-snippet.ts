import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import { FOLDED_DIACRITIC, hasCjk } from '../storage/session-search-cjk'

const WORD_CHAR = /[\p{L}\p{N}\p{Co}]/u
const CONTEXT_BEFORE_POINTS = 32
const SNIPPET_TARGET_POINTS = 140
const ELLIPSIS = '\u2026'

type SearchTarget = { points: string[]; cjk: boolean }
type MatchSpan = { start: number; end: number; cjk: boolean }

function isNonCjkWordChar(ch: string): boolean {
  return WORD_CHAR.test(ch) && !hasCjk(ch)
}

// Keep uncomposed accents attached for display while matching the tokenizer's base point.
function prosePoints(text: string): string[] {
  const points: string[] = []
  for (const ch of text.normalize('NFC')) {
    if (points.length && FOLDED_DIACRITIC.test(ch)) {
      points[points.length - 1] += ch
    } else {
      points.push(ch)
    }
  }
  return points
}

function foldPoint(point: string): string {
  const ch = String.fromCodePoint(point.codePointAt(0)!)
  // unicode61 folds both sigma forms to σ, even at the end of a word.
  if (ch === 'ς') {
    return 'σ'
  }
  // unicode61's default folds single Latin accents, but keeps multi-accent letters.
  if (ch >= '\u00c0' && /^\p{Script=Latin}$/u.test(ch)) {
    const decomposed = ch.normalize('NFD')
    if (/^[a-zA-Z]\p{M}$/u.test(decomposed)) {
      return decomposed[0]!.toLowerCase()
    }
    if (ch === 'ſ' || ch === 'ẛ') {
      return 's'
    }
  }
  return Array.from(ch.toLowerCase())[0] ?? ch
}

function buildSearchTargets(terms: readonly string[]): SearchTarget[] {
  const seen = new Set<string>()
  const targets: SearchTarget[] = []
  for (const raw of terms) {
    const trimmed = raw.trim()
    if (!trimmed) {
      continue
    }
    const points = prosePoints(trimmed).map(foldPoint)
    const key = points.join('')
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    targets.push({ points, cjk: hasCjk(trimmed) })
  }
  return targets.sort((left, right) => right.points.length - left.points.length)
}

function matchesAt(
  folded: readonly string[],
  rawPoints: readonly string[],
  start: number,
  target: SearchTarget
): boolean {
  const len = target.points.length
  if (start + len > folded.length) {
    return false
  }
  if (isNonCjkWordChar(target.points[0]!) && start > 0 && isNonCjkWordChar(rawPoints[start - 1]!)) {
    return false
  }
  if (
    isNonCjkWordChar(target.points[len - 1]!) &&
    start + len < rawPoints.length &&
    isNonCjkWordChar(rawPoints[start + len]!)
  ) {
    return false
  }
  for (let i = 0; i < len; i += 1) {
    if (folded[start + i] !== target.points[i]) {
      return false
    }
  }
  return true
}

function* orderedMatchSpans(
  folded: readonly string[],
  rawPoints: readonly string[],
  longestFirst: readonly SearchTarget[]
): Generator<MatchSpan> {
  // Visit positions in source order and skip over the longest match at each position.
  let start = 0
  while (start < folded.length) {
    const match = longestFirst.find((target) => matchesAt(folded, rawPoints, start, target))
    if (!match) {
      start += 1
      continue
    }
    const end = start + match.points.length
    yield { start, end, cjk: match.cjk }
    start = end
  }
}

/** Render a bounded prose snippet highlighting exact CJK and mixed query matches without bigram artifacts. */
export function buildCjkProseSnippet(
  text: string,
  terms: readonly string[],
  maxChars: number
): { text: string; truncated: boolean } | null {
  if (!text) {
    return null
  }
  const targets = buildSearchTargets(terms)
  if (targets.length === 0) {
    return null
  }
  const rawPoints = prosePoints(text)
  const folded = rawPoints.map(foldPoint)
  const spans = () => orderedMatchSpans(folded, rawPoints, targets)
  let first: MatchSpan | undefined
  let anchor: MatchSpan | undefined
  for (const span of spans()) {
    first ??= span
    if (span.cjk) {
      anchor = span
      break
    }
  }
  if (!first) {
    return null
  }
  anchor ??= first
  let windowStart = Math.max(0, anchor.start - CONTEXT_BEFORE_POINTS)
  if (first.start < windowStart && anchor.end - first.start <= SNIPPET_TARGET_POINTS) {
    windowStart = first.start
  }
  const contextBudget = maxChars - (anchor.end - anchor.start)
  const contextTruncated =
    contextBudget >= 0 && anchor.start - windowStart + Number(windowStart > 0) > contextBudget
  if (contextTruncated) {
    windowStart = anchor.start - Math.max(0, contextBudget - 1)
  }
  const windowEnd = Math.min(
    rawPoints.length,
    Math.max(windowStart + SNIPPET_TARGET_POINTS, anchor.end + CONTEXT_BEFORE_POINTS)
  )
  const pieces: { kind: 'text' | 'mark'; value: string }[] = []
  if (windowStart > 0 && contextBudget !== 0) {
    pieces.push({ kind: 'text', value: ELLIPSIS })
  }
  let cursor = windowStart
  for (const span of spans()) {
    if (span.end <= windowStart) {
      continue
    }
    if (span.start >= windowEnd) {
      break
    }
    const start = Math.max(span.start, windowStart)
    const end = Math.min(span.end, windowEnd)
    if (start > cursor) {
      pieces.push({ kind: 'text', value: rawPoints.slice(cursor, start).join('') })
    }
    pieces.push({ kind: 'mark', value: SESSION_SEARCH_SNIPPET_MARK_OPEN })
    pieces.push({ kind: 'text', value: rawPoints.slice(start, end).join('') })
    pieces.push({ kind: 'mark', value: SESSION_SEARCH_SNIPPET_MARK_CLOSE })
    cursor = end
  }
  if (cursor < windowEnd) {
    pieces.push({ kind: 'text', value: rawPoints.slice(cursor, windowEnd).join('') })
  }
  if (windowEnd < rawPoints.length) {
    pieces.push({ kind: 'text', value: ELLIPSIS })
  }
  const { text: snippet, truncated } = renderWindow(pieces, maxChars)
  return { text: snippet, truncated: contextTruncated || truncated }
}

function renderWindow(
  pieces: readonly { kind: 'text' | 'mark'; value: string }[],
  maxChars: number
): { text: string; truncated: boolean } {
  let out = ''
  let shown = 0
  let openedAt: number | null = null
  for (const piece of pieces) {
    if (piece.kind === 'mark') {
      const open = piece.value === SESSION_SEARCH_SNIPPET_MARK_OPEN
      openedAt = open ? out.length : null
      out += piece.value
      continue
    }
    const points = Array.from(piece.value)
    if (shown + points.length <= maxChars) {
      shown += points.length
      out += piece.value
      continue
    }
    out += points.slice(0, maxChars - shown).join('')
    return { text: openedAt === null ? out : out.slice(0, openedAt), truncated: true }
  }
  return { text: out, truncated: false }
}
