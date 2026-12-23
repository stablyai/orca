import { uniqueLinePositions } from './mobile-diff-line-anchors'
import type { MobileDiffLine } from './mobile-diff-lines'
import type { LineRange } from '../diff-screen/MobileDiffReviewLines'

// A lone brace or blank line doesn't tell which block it belongs to.
const HAS_WORD = /[\p{L}\p{N}]/u

/** Null unless the picked lines and the text out to the nearest landmark each side moved together. */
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
  const first = range.startLine - 1
  const last = range.line - 1
  let above = last
  while (above >= 0 && landmarkShift(above) === null) {
    above -= 1
  }
  let below = first
  while (below < before.length && landmarkShift(below) === null) {
    below += 1
  }
  const shift = landmarkShift(above >= 0 ? above : below)
  if (shift === null) {
    return null
  }
  // Past either edge both sides are undefined, so an edge matches only an edge.
  const moved = (index: number) => before[index] === after[index + shift]
  for (let index = Math.min(above, first); index <= Math.max(below, last); index += 1) {
    if (!moved(index)) {
      return null
    }
  }
  const nextWordMoved = (step: 1 | -1) => {
    let index = above + step
    while (index >= 0 && index < before.length && !HAS_WORD.test(before[index])) {
      index += step
    }
    return index >= 0 && index < before.length && moved(index)
  }
  // One line alone may have been written anew elsewhere, so a line beside it must have moved too.
  if (above === below && !nextWordMoved(-1) && !nextWordMoved(1)) {
    return null
  }
  return { startLine: range.startLine + shift, line: range.line + shift }
}

function newFileLines(lines: readonly MobileDiffLine[]): string[] {
  return lines.filter((line) => line.newLineNumber !== undefined).map((line) => line.text)
}
