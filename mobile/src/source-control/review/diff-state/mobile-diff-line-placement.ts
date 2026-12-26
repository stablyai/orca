import { uniqueLinePositions } from './mobile-diff-line-anchors'
import type { MobileDiffLine } from './mobile-diff-lines'
import type { LineRange } from '../diff-screen/MobileDiffReviewLines'

// A lone brace or blank line doesn't tell which block it belongs to.
const HAS_WORD = /[\p{L}\p{N}]/u

/** Null unless the picked lines and the text out to a landmark moved together. */
export function placeMobileDiffRange(
  range: LineRange,
  pickedIn: readonly MobileDiffLine[],
  loaded: readonly MobileDiffLine[]
): LineRange | null {
  const before = newFileLines(pickedIn)
  const after = newFileLines(loaded)
  if (before.length === after.length && before.every((text, index) => text === after[index])) {
    return range
  }
  const positionsBefore = uniqueLinePositions(before)
  const positionsAfter = uniqueLinePositions(after)
  // A landmark is a line that occurs once in both loads.
  const landmarkShift = (index: number): number | null => {
    const text = before[index]
    const position = positionsAfter.get(text) ?? -1
    return HAS_WORD.test(text) && positionsBefore.get(text) === index && position >= 0
      ? position - index
      : null
  }
  // The closest landmark from `index` on, or the file's edge.
  const nextLandmark = (index: number, step: 1 | -1): number => {
    let next = index
    while (next >= 0 && next < before.length && landmarkShift(next) === null) {
      next += step
    }
    return next
  }
  const first = range.startLine - 1
  const last = range.line - 1
  const above = nextLandmark(last, -1)
  const below = nextLandmark(first, 1)
  const shift = landmarkShift(above >= 0 ? above : below)
  if (shift === null) {
    return null
  }
  // Past either edge both sides are undefined, so an edge matches only an edge.
  const moved = (from: number, to: number): boolean => {
    for (let index = from; index <= to; index += 1) {
      if (before[index] !== after[index + shift]) {
        return false
      }
    }
    return true
  }
  if (!moved(Math.min(above, first), Math.max(below, last))) {
    return null
  }
  // One landmark alone may have been written anew elsewhere, so the next one on a side must have moved too.
  // The file's end is no landmark once lines shifted: a block added there can end in the same lines.
  const atEnd = (index: number): boolean => shift !== 0 && index === before.length
  const next = nextLandmark(above + 1, 1)
  if (
    (above === below || atEnd(below)) &&
    !moved(nextLandmark(above - 1, -1), above) &&
    (atEnd(next) || !moved(above, next))
  ) {
    return null
  }
  return { startLine: range.startLine + shift, line: range.line + shift }
}

function newFileLines(lines: readonly MobileDiffLine[]): string[] {
  return lines.filter((line) => line.newLineNumber !== undefined).map((line) => line.text)
}
