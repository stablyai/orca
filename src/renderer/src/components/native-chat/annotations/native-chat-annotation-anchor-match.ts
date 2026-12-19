import { serializeVisibleRangeText } from '../../../../../shared/markdown/markdown-math-selection'
import {
  rangeInStableSegments,
  type StableAnnotationSegment
} from './native-chat-annotation-anchor-segments'

export type AnnotationSourceEntry = {
  source: Element
  segments: StableAnnotationSegment[]
  text: string
  baseOffset: number
}

type RangeCandidate = {
  source: Element
  segments: StableAnnotationSegment[]
  localStart: number
  length: number
  start: number
}

type NormalizedSegmentText = {
  text: string
  rawStarts: number[]
  rawEnds: number[]
}

export function normalizeAnnotationWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function buildNormalizedSegmentText(
  segments: readonly StableAnnotationSegment[]
): NormalizedSegmentText {
  const chars: string[] = []
  const rawStarts: number[] = []
  const rawEnds: number[] = []
  let rawOffset = 0
  let pendingSpace = false
  let pendingSpaceStart = 0
  let pendingSpaceEnd = 0
  for (const segment of segments) {
    if (segment.breakBefore && chars.length > 0 && !pendingSpace) {
      pendingSpace = true
      pendingSpaceStart = rawOffset
      pendingSpaceEnd = rawOffset
    }
    const value = segment.text
    for (let i = 0; i < value.length; i += 1) {
      const ch = value[i]!
      const pos = rawOffset + i
      if (/\s/.test(ch)) {
        if (chars.length > 0) {
          if (!pendingSpace) {
            pendingSpace = true
            pendingSpaceStart = pos
          }
          pendingSpaceEnd = pos + 1
        }
        continue
      }
      if (pendingSpace) {
        chars.push(' ')
        rawStarts.push(pendingSpaceStart)
        rawEnds.push(pendingSpaceEnd)
        pendingSpace = false
      }
      chars.push(ch)
      rawStarts.push(pos)
      rawEnds.push(pos + 1)
    }
    rawOffset += value.length
  }
  return { text: chars.join(''), rawStarts, rawEnds }
}

function pickClosestCandidate<T extends { start: number }>(
  candidates: readonly T[],
  targetStart: number,
  quoteLength: number
): T | null {
  if (candidates.length === 0) {
    return null
  }
  if (candidates.length === 1) {
    return candidates[0]!
  }
  let best = candidates[0]!
  let bestDistance = Math.abs(best.start - targetStart)
  let secondDistance = Infinity
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]!
    const distance = Math.abs(candidate.start - targetStart)
    if (distance < bestDistance) {
      secondDistance = bestDistance
      best = candidate
      bestDistance = distance
    } else if (distance < secondDistance) {
      secondDistance = distance
    }
  }
  // Reject ties and ambiguous shifts on repeated words so edited replies do not jump to another copy.
  if (
    bestDistance === secondDistance ||
    (bestDistance >= Math.min(4, quoteLength) && secondDistance <= bestDistance * 1.5)
  ) {
    return null
  }
  return best
}

export function resolveFallbackAnnotationRange(
  root: HTMLElement,
  entries: readonly AnnotationSourceEntry[],
  quote: string,
  startOffset: number
): Range | null {
  const exactCandidates: RangeCandidate[] = []
  for (const entry of entries) {
    let searchFrom = 0
    while (searchFrom <= entry.text.length - quote.length) {
      const localStart = entry.text.indexOf(quote, searchFrom)
      if (localStart === -1) {
        break
      }
      exactCandidates.push({
        source: entry.source,
        segments: entry.segments,
        localStart,
        length: quote.length,
        start: entry.baseOffset + localStart
      })
      searchFrom = localStart + 1
    }
  }
  if (exactCandidates.length > 0) {
    const picked = pickClosestCandidate(exactCandidates, startOffset, quote.length)
    return picked
      ? rangeInStableSegments(picked.source, picked.segments, picked.localStart, picked.length)
      : null
  }

  const normalizedQuote = normalizeAnnotationWhitespace(quote)
  if (!normalizedQuote) {
    return null
  }
  const normalizedCandidates: RangeCandidate[] = []
  for (const entry of entries) {
    const normalized = buildNormalizedSegmentText(entry.segments)
    let searchFrom = 0
    while (searchFrom <= normalized.text.length - normalizedQuote.length) {
      const matchStart = normalized.text.indexOf(normalizedQuote, searchFrom)
      if (matchStart === -1) {
        break
      }
      const rawStart = normalized.rawStarts[matchStart]!
      const rawEnd = normalized.rawEnds[matchStart + normalizedQuote.length - 1]!
      normalizedCandidates.push({
        source: entry.source,
        segments: entry.segments,
        localStart: rawStart,
        length: rawEnd - rawStart,
        start: entry.baseOffset + rawStart
      })
      searchFrom = matchStart + 1
    }
  }
  const picked = pickClosestCandidate(normalizedCandidates, startOffset, normalizedQuote.length)
  if (!picked) {
    return null
  }
  const candidate = rangeInStableSegments(
    picked.source,
    picked.segments,
    picked.localStart,
    picked.length
  )
  return candidate &&
    normalizeAnnotationWhitespace(serializeVisibleRangeText(candidate, root)) === normalizedQuote
    ? candidate
    : null
}
