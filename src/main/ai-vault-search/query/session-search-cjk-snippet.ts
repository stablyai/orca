import {
  SESSION_SEARCH_SNIPPET_MARK_CLOSE,
  SESSION_SEARCH_SNIPPET_MARK_OPEN
} from './session-search-engine-types'
import { hasCjk } from '../storage/session-search-cjk'

const WORD_CHAR = /[\p{L}\p{N}\p{Co}]/u
const CONTEXT_BEFORE_POINTS = 32
const SNIPPET_TARGET_POINTS = 140
const ELLIPSIS = '\u2026'

type SearchTarget = { points: string[]; cjk: boolean }
type MatchSpan = { start: number; end: number; cjk: boolean }

function isNonCjkWordChar(ch: string): boolean {
  return WORD_CHAR.test(ch) && !hasCjk(ch)
}

function foldPoint(ch: string): string {
  return Array.from(ch.toLowerCase())[0] ?? ch
}

function buildSearchTargets(terms: readonly string[]): SearchTarget[] {
  const seen = new Set<string>()
  const targets: SearchTarget[] = []
  for (const raw of terms) {
    const trimmed = raw.trim().normalize('NFC')
    if (!trimmed) {
      continue
    }
    const points = Array.from(trimmed).map(foldPoint)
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

function findMatchSpans(
  folded: readonly string[],
  rawPoints: readonly string[],
  targets: readonly SearchTarget[]
): MatchSpan[] {
  const candidates: MatchSpan[] = []
  for (const target of targets) {
    const len = target.points.length
    if (len === 0 || len > folded.length) {
      continue
    }
    const limit = folded.length - len
    for (let start = 0; start <= limit; start += 1) {
      if (matchesAt(folded, rawPoints, start, target)) {
        candidates.push({ start, end: start + len, cjk: target.cjk })
      }
    }
  }
  candidates.sort(
    (left, right) => left.start - right.start || right.end - right.start - (left.end - left.start)
  )
  const merged: MatchSpan[] = []
  let lastEnd = -1
  for (const span of candidates) {
    if (span.start >= lastEnd) {
      merged.push(span)
      lastEnd = span.end
    }
  }
  return merged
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
  const rawPoints = Array.from(text.normalize('NFC'))
  const folded = rawPoints.map(foldPoint)
  const spans = findMatchSpans(folded, rawPoints, targets)
  if (spans.length === 0) {
    return null
  }
  const anchor = spans.find((span) => span.cjk) ?? spans[0]!
  let windowStart = Math.max(0, anchor.start - CONTEXT_BEFORE_POINTS)
  if (spans[0]!.start < windowStart && anchor.end - spans[0]!.start <= SNIPPET_TARGET_POINTS) {
    windowStart = spans[0]!.start
  }
  const windowEnd = Math.min(
    rawPoints.length,
    Math.max(windowStart + SNIPPET_TARGET_POINTS, anchor.end + CONTEXT_BEFORE_POINTS)
  )
  const pieces: { kind: 'text' | 'mark'; value: string }[] = []
  if (windowStart > 0) {
    pieces.push({ kind: 'text', value: ELLIPSIS })
  }
  let cursor = windowStart
  for (const span of spans) {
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
  return renderWindow(pieces, maxChars)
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
