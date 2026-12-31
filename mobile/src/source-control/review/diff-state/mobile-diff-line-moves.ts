import { buildMobileDiffChanges } from './mobile-diff-line-changes'
import type { MobileDiffLine } from './mobile-diff-lines'

export type LineRange = { startLine: number; line: number }

/** Lines picked in one read of a file's diff, by their numbers in that read. */
export type PickedLines = LineRange & { itemKey: string; lines: readonly MobileDiffLine[] }

/** What the reader opened, by line index in one read of the diff. */
export type OpenedLines = {
  lines: readonly MobileDiffLine[]
  /** Unchanged lines out of their folds. */
  unfolded: ReadonlySet<number>
  /** How much of each long line shows. */
  limits: ReadonlyMap<number, number>
}

// An added line that becomes context, once committed say, is still the same line of the file.
const SIDE: Record<MobileDiffLine['kind'], string> = {
  context: ' ',
  add: ' ',
  delete: '-',
  'no-final-newline': '\\'
}
const lineKey = (line: MobileDiffLine): string => SIDE[line.kind] + line.text

/** For each line of one read of a file's diff, its index in a newer read; -1 once its text is gone. */
export function mobileDiffLineMoves(
  from: readonly MobileDiffLine[],
  to: readonly MobileDiffLine[]
): Int32Array {
  const moves = new Int32Array(from.length).fill(-1)
  const shorter = Math.min(from.length, to.length)
  const isSame = (index: number, toIndex: number) => {
    const line = from[index]!
    const other = to[toIndex]!
    return line === other || (line.text === other.text && SIDE[line.kind] === SIDE[other.kind])
  }
  let start = 0
  while (start < shorter && isSame(start, start)) {
    moves[start] = start
    start += 1
  }
  let fromEnd = from.length
  let toEnd = to.length
  while (fromEnd > start && toEnd > start && isSame(fromEnd - 1, toEnd - 1)) {
    fromEnd -= 1
    toEnd -= 1
    moves[fromEnd] = toEnd
  }
  let fromIndex = start
  let toIndex = start
  for (const { count, added, removed } of buildMobileDiffChanges(
    from.slice(start, fromEnd).map(lineKey),
    to.slice(start, toEnd).map(lineKey)
  )) {
    if (added) {
      toIndex += count
    } else if (removed) {
      fromIndex += count
    } else {
      for (let step = 0; step < count; step += 1) {
        moves[fromIndex] = toIndex
        fromIndex += 1
        toIndex += 1
      }
    }
  }
  return moves
}

/** Where picked lines stand in a newer read; null unless all of them are still there, together. */
export function placePickedLines(
  picked: PickedLines,
  lines: readonly MobileDiffLine[]
): LineRange | null {
  if (picked.lines === lines) {
    return { startLine: picked.startLine, line: picked.line }
  }
  const moves = mobileDiffLineMoves(picked.lines, lines)
  let shift: number | null = null
  for (const [index, { kind, newLineNumber }] of picked.lines.entries()) {
    if (
      kind === 'delete' ||
      newLineNumber === undefined ||
      newLineNumber < picked.startLine ||
      newLineNumber > picked.line
    ) {
      continue
    }
    const now = lines[moves[index]!]?.newLineNumber
    if (now === undefined || (shift !== null && now - newLineNumber !== shift)) {
      return null
    }
    shift = now - newLineNumber
  }
  return shift === null ? null : { startLine: picked.startLine + shift, line: picked.line + shift }
}

/** What the reader opened, still open in a newer read of the file. */
export function carryOpenedLines(
  opened: OpenedLines,
  lines: readonly MobileDiffLine[]
): OpenedLines {
  if (opened.lines === lines) {
    return opened
  }
  if (opened.unfolded.size === 0 && opened.limits.size === 0) {
    return { ...opened, lines }
  }
  const moves = mobileDiffLineMoves(opened.lines, lines)
  const isKept = (index: number) => moves[index] !== undefined && moves[index] >= 0
  return {
    lines,
    unfolded: new Set([...opened.unfolded].filter(isKept).map((index) => moves[index]!)),
    limits: new Map(
      [...opened.limits]
        .filter(([index]) => isKept(index))
        .map(([index, limit]) => [moves[index]!, limit])
    )
  }
}
