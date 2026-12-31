import { diffWordsWithSpace } from 'diff'
import type { MobileSyntaxSegment } from '../../../../files/session-documents/mobile-file-syntax'

export type MobileDiffSegment = MobileSyntaxSegment & { changed: boolean }

type TextRange = { start: number; end: number }
type DiffRowLine = { kind: string; text: string }

// Word diffs cost up to tokens x edits per pair; long lines, heavy rewrites and huge cards stay plain.
const MAX_WORD_DIFF_LINE_CHARS = 300
const MAX_WORD_DIFF_PAIRS = 200
const MAX_WORD_DIFF_EDITS = 48
// A pair sharing less than this much text was rewritten, and marking every word of it says nothing.
const MIN_SHARED_RATIO = 0.4

function pairRanges(removed: string, added: string): [TextRange[], TextRange[]] | null {
  const removedRanges: TextRange[] = []
  const addedRanges: TextRange[] = []
  let removedAt = 0
  let addedAt = 0
  let shared = 0
  const parts = diffWordsWithSpace(removed, added, { maxEditLength: MAX_WORD_DIFF_EDITS })
  if (!parts) {
    return null
  }
  for (const part of parts) {
    const length = part.value.length
    if (part.removed) {
      removedRanges.push({ start: removedAt, end: removedAt + length })
      removedAt += length
    } else if (part.added) {
      addedRanges.push({ start: addedAt, end: addedAt + length })
      addedAt += length
    } else {
      shared += length
      removedAt += length
      addedAt += length
    }
  }
  return shared >= MIN_SHARED_RATIO * Math.max(removed.length, added.length)
    ? [removedRanges, addedRanges]
    : null
}

/** Changed words per row index: each removed row is paired with the added row at the same place in its change. */
export function mobileDiffWordRanges(lines: readonly DiffRowLine[]): Map<number, TextRange[]> {
  const ranges = new Map<number, TextRange[]>()
  let pairs = 0
  let index = 0
  while (index < lines.length && pairs < MAX_WORD_DIFF_PAIRS) {
    if (lines[index]!.kind !== 'del') {
      index += 1
      continue
    }
    const delStart = index
    while (lines[index]?.kind === 'del') {
      index += 1
    }
    const addStart = index
    while (lines[index]?.kind === 'add') {
      index += 1
    }
    const count = Math.min(addStart - delStart, index - addStart)
    for (let i = 0; i < count && pairs < MAX_WORD_DIFF_PAIRS; i += 1, pairs += 1) {
      const removed = lines[delStart + i]!.text
      const added = lines[addStart + i]!.text
      if (removed.length > MAX_WORD_DIFF_LINE_CHARS || added.length > MAX_WORD_DIFF_LINE_CHARS) {
        continue
      }
      const pair = pairRanges(removed, added)
      if (pair) {
        ranges.set(delStart + i, pair[0])
        ranges.set(addStart + i, pair[1])
      }
    }
  }
  return ranges
}

/** Cuts syntax segments at changed-word edges; the pieces join back to the same text. */
export function markChangedWords(
  segments: readonly MobileSyntaxSegment[],
  ranges: readonly TextRange[] | undefined
): MobileDiffSegment[] {
  if (!ranges || ranges.length === 0) {
    return segments.map((segment) => ({ ...segment, changed: false }))
  }
  const out: MobileDiffSegment[] = []
  let offset = 0
  let rangeIndex = 0
  for (const segment of segments) {
    const end = offset + segment.text.length
    let at = offset
    while (at < end) {
      while (rangeIndex < ranges.length && ranges[rangeIndex]!.end <= at) {
        rangeIndex += 1
      }
      const range = ranges[rangeIndex]
      const inside = range !== undefined && range.start <= at
      const stop = Math.min(end, range === undefined ? end : inside ? range.end : range.start)
      out.push({
        kind: segment.kind,
        text: segment.text.slice(at - offset, stop - offset),
        changed: inside
      })
      at = stop
    }
    offset = end
  }
  return out
}
