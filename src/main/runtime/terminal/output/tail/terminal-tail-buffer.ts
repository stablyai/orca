import { containsTerminalVerticalLineControl } from '../terminal-ansi-normalization'
import { ownRetainedString } from '../../../../../shared/text/own-retained-string'
import { sliceTailAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import {
  createTerminalLineRing,
  type TerminalLineRing,
  type TerminalLineRingOwner
} from './terminal-line-ring'
import {
  applyTerminalLineControls,
  breakZshUnfinishedLines,
  consumeTerminalTailCompleteSegments,
  isDefaultTailCursor,
  retainPartialLineBlanks,
  splitRetainedTerminalTailSegments,
  trimTerminalLineRight
} from './terminal-tail-line-controls'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'
import { maxUpwardCursorReach } from './terminal-tail-redraw-reach'
import {
  appendNormalizedToMultilineTailBufferUnwindowed,
  type RetainedTailRedrawCursor
} from './terminal-tail-redraw-buffer'
import {
  EMPTY_CUT_RANGES,
  EMPTY_CUT_RANGE_MAP,
  clipCutRanges,
  prefixCutRanges,
  type RetainedCutRange
} from './terminal-tail-cut-ranges'

type CompletedCutLineData = {
  offsets: number[]
  ranges: ReadonlyMap<number, readonly RetainedCutRange[]>
}

function resolvePreviousPartialCutRanges(
  previousPartialLineCut: boolean | readonly RetainedCutRange[],
  boundedLength: number,
  wasCapped: boolean
): readonly RetainedCutRange[] {
  if (wasCapped) {
    return prefixCutRanges(boundedLength)
  }
  if (typeof previousPartialLineCut === 'boolean') {
    return previousPartialLineCut ? prefixCutRanges(boundedLength) : EMPTY_CUT_RANGES
  }
  return clipCutRanges(previousPartialLineCut, boundedLength)
}

function completedCutLineData(
  previousPartialWasCut: boolean,
  newCompleteLines: number,
  omittedNewCompleteLines: number,
  firstCompletedRaw: string | undefined,
  previousCutRanges: readonly RetainedCutRange[]
): CompletedCutLineData {
  const empty: CompletedCutLineData = { offsets: [], ranges: EMPTY_CUT_RANGE_MAP }
  if (
    !previousPartialWasCut ||
    newCompleteLines === 0 ||
    omittedNewCompleteLines > 0 ||
    firstCompletedRaw === undefined ||
    previousCutRanges.length === 0
  ) {
    return empty
  }
  const ranges = applyTerminalLineControls(firstCompletedRaw, previousCutRanges).cutContentRanges
  return ranges.length > 0 ? { offsets: [0], ranges: new Map([[0, ranges]]) } : empty
}

function partialSegmentCutRanges(
  previousCutRanges: readonly RetainedCutRange[],
  newCompleteLines: number
): readonly RetainedCutRange[] {
  return newCompleteLines === 0 ? previousCutRanges : EMPTY_CUT_RANGES
}

function retainedPartialCutRanges(
  ranges: readonly RetainedCutRange[],
  sliced: boolean,
  retainedLength: number
): readonly RetainedCutRange[] {
  return sliced ? prefixCutRanges(retainedLength) : clipCutRanges(ranges, retainedLength)
}

function sharedPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length)
  let index = 0
  while (index < limit && left.charCodeAt(index) === right.charCodeAt(index)) {
    index += 1
  }
  return index
}

function survivingPartialPrefixLength(
  boundedPreviousPartialLine: string,
  brokenChunk: string,
  previousPartialWasCut: boolean,
  keepsPartial: boolean
): number {
  if (!previousPartialWasCut) {
    return keepsPartial ? boundedPreviousPartialLine.length : 0
  }
  return sharedPrefixLength(boundedPreviousPartialLine, brokenChunk)
}

function survivingPartialCutRanges(
  previousCutRanges: readonly RetainedCutRange[],
  keepsPartial: boolean,
  survivingPrefixLength: number
): readonly RetainedCutRange[] {
  if (previousCutRanges.length === 0 || survivingPrefixLength === 0) {
    return EMPTY_CUT_RANGES
  }
  return keepsPartial ? previousCutRanges : clipCutRanges(previousCutRanges, survivingPrefixLength)
}

function suffixCutRanges(
  previousCutRanges: ReadonlyMap<number, readonly RetainedCutRange[]>,
  prefixLength: number
): ReadonlyMap<number, readonly RetainedCutRange[]> {
  if (previousCutRanges.size === 0) {
    return EMPTY_CUT_RANGE_MAP
  }
  const next = new Map<number, readonly RetainedCutRange[]>()
  for (const [row, ranges] of previousCutRanges) {
    if (row >= prefixLength) {
      next.set(row - prefixLength, ranges)
    }
  }
  return next.size > 0 ? next : EMPTY_CUT_RANGE_MAP
}

/**
 * Append a normalized chunk into `previousLines`, mutating the ring in place unless it is the
 * shared readonly empty ring (in which case a fresh mutable ring is returned).
 *
 * Aliasing contract: callers sharing a ring across records (e.g. PTY + mirrored leaf) must detach
 * any diverged record via `detachSharedTailRings` before mutating. Passing `owner` throws in
 * test/e2e/dev builds and safely clones + logs a rate-limited warning in production.
 */
export function appendNormalizedToTailBuffer(
  previousLines: TerminalLineRing,
  previousPartialLine: string,
  normalizedChunk: string,
  previousRedrawCursor: RetainedTailRedrawCursor | null = null,
  normalizedHasVerticalControl?: boolean,
  previousPartialLineCut: boolean | readonly RetainedCutRange[] = false,
  owner?: TerminalLineRingOwner
): {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
  partialLineCutRanges: readonly RetainedCutRange[]
  newlyCompletedCutLineOffsets: number[]
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  // Why: fullscreen TUIs emit long newline-free redraw streams; keep the line transcript for pagination but bound partial-line work.
  const previousPartialWasCapped = previousPartialLine.length > MAX_TAIL_PARTIAL_CHARS
  const boundedPreviousPartialLine = sliceTailAtCodeUnitLimit(
    previousPartialLine,
    MAX_TAIL_PARTIAL_CHARS
  )
  const previousPartialCutRanges = resolvePreviousPartialCutRanges(
    previousPartialLineCut,
    boundedPreviousPartialLine.length,
    previousPartialWasCapped
  )
  const previousPartialWasCut = previousPartialCutRanges.length > 0
  const targetLines =
    owner !== undefined ? previousLines.ensureWritableForOwner(owner) : previousLines
  if (normalizedChunk.length === 0) {
    return {
      lines: targetLines,
      partialLine: previousPartialLine,
      redrawCursor: previousRedrawCursor,
      truncated: false,
      partialLineCut: previousPartialCutRanges.length > 0,
      partialLineCutRanges: previousPartialCutRanges,
      newlyCompletedCutLineOffsets: [],
      newCompleteLines: 0,
      newlyCompletedLines: []
    }
  }

  const combinedChunk =
    boundedPreviousPartialLine.length > 0
      ? `${boundedPreviousPartialLine}${normalizedChunk}`
      : normalizedChunk
  const cursorIsAtEnd =
    !previousRedrawCursor ||
    (previousRedrawCursor.rowFromEnd === 0 &&
      previousRedrawCursor.column === boundedPreviousPartialLine.length)
  // Only the new chunk is searched: the partial line holds no `\r`, and can be thousands of blanks.
  if (cursorIsAtEnd && normalizedChunk.includes('\r \r')) {
    const brokenChunk = breakZshUnfinishedLines(combinedChunk)
    if (brokenChunk !== combinedChunk) {
      const keepsPartial = brokenChunk.startsWith(boundedPreviousPartialLine)
      const survivingPrefixLength = survivingPartialPrefixLength(
        boundedPreviousPartialLine,
        brokenChunk,
        previousPartialWasCut,
        keepsPartial
      )
      return appendNormalizedToTailBuffer(
        targetLines,
        boundedPreviousPartialLine.slice(0, survivingPrefixLength),
        brokenChunk.slice(survivingPrefixLength),
        keepsPartial ? previousRedrawCursor : null,
        normalizedHasVerticalControl,
        survivingPartialCutRanges(previousPartialCutRanges, keepsPartial, survivingPrefixLength),
        owner
      )
    }
  }
  const hasVerticalControl =
    normalizedHasVerticalControl ?? containsTerminalVerticalLineControl(combinedChunk)
  if (previousRedrawCursor || hasVerticalControl) {
    return appendNormalizedToMultilineTailBuffer(
      targetLines,
      boundedPreviousPartialLine,
      normalizedChunk,
      previousPartialCutRanges,
      previousRedrawCursor,
      owner
    )
  }

  // Why: status UIs redraw one line via CR/backspace/erase; retain the latest redraw segment instead of appending every spinner frame.
  const segments = splitRetainedTerminalTailSegments(combinedChunk)
  const firstCompletedRaw = segments.completeSegments[0]
  const newlyCompletedLines = consumeTerminalTailCompleteSegments(
    segments.completeSegments,
    combinedChunk
  )
  for (let index = 0; index < newlyCompletedLines.length; index += 1) {
    // Why own: every retained row is sliced from this chunk but outlives it by up to
    // MAX_TAIL_LINES chunks, so an un-owned row would pin its parent chunk.
    newlyCompletedLines[index] = ownRetainedString(
      trimTerminalLineRight(newlyCompletedLines[index]!)
    )
  }
  const partialResult = applyTerminalLineControls(
    segments.partialSegment,
    partialSegmentCutRanges(previousPartialCutRanges, segments.completeLineCount)
  )
  const nextPartialLine = retainPartialLineBlanks(partialResult.text)
  const boundedNextPartial = sliceTailAtCodeUnitLimit(nextPartialLine, MAX_TAIL_PARTIAL_CHARS)
  const retainedPartialLine = ownRetainedString(boundedNextPartial)
  const newCompleteLines = segments.completeLineCount
  const omittedNewCompleteLines = newCompleteLines - newlyCompletedLines.length
  const completedCuts = completedCutLineData(
    previousPartialWasCut,
    newCompleteLines,
    omittedNewCompleteLines,
    firstCompletedRaw,
    previousPartialCutRanges
  )
  const newlyCompletedCutLineOffsets = completedCuts.offsets
  const newlyCompletedCutLineRanges = completedCuts.ranges
  const partialLineCutRanges = retainedPartialCutRanges(
    partialResult.cutContentRanges,
    nextPartialLine.length > MAX_TAIL_PARTIAL_CHARS,
    retainedPartialLine.length
  )
  const partialLineCut = partialLineCutRanges.length > 0

  // The plain path only ever appends, so the whole previous tail carries unless it was discarded.
  const carriesPreviousLines = newCompleteLines === 0 || omittedNewCompleteLines === 0
  // Why gated: a chunk that neither completes a line nor grows the partial cannot breach the
  // character cap, and re-checking it would evict on a tail that has not changed size.
  const charCapPartialChars =
    newCompleteLines > 0 || retainedPartialLine.length > previousPartialLine.length
      ? trimTerminalLineRight(retainedPartialLine).length
      : null

  let nextLines = targetLines
  let builtTruncated = false
  if (carriesPreviousLines) {
    if (newlyCompletedLines.length > 0) {
      if (nextLines.isReadonlyEmpty) {
        nextLines = createTerminalLineRing({ trackSentinels: true, owner })
      }
      builtTruncated = nextLines.append(
        newlyCompletedLines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        charCapPartialChars,
        true,
        newlyCompletedCutLineRanges
      )
    } else if (charCapPartialChars !== null && nextLines.length > 0) {
      builtTruncated = nextLines.append(
        newlyCompletedLines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        charCapPartialChars
      )
    }
  } else {
    if (nextLines.isReadonlyEmpty) {
      nextLines = createTerminalLineRing({ trackSentinels: true, owner })
    }
    builtTruncated = nextLines.replaceAll(
      newlyCompletedLines,
      MAX_TAIL_LINES,
      MAX_TAIL_CHARS,
      charCapPartialChars,
      true,
      newlyCompletedCutLineRanges
    )
  }

  const truncated =
    previousPartialWasCapped ||
    omittedNewCompleteLines > 0 ||
    nextPartialLine.length > MAX_TAIL_PARTIAL_CHARS ||
    builtTruncated

  const redrawCursor =
    !partialResult.hadControl || isDefaultTailCursor(nextPartialLine, partialResult.cursorColumn)
      ? null
      : {
          rowFromEnd: 0,
          column: partialResult.cursorColumn
        }

  return {
    lines: nextLines,
    partialLine: retainedPartialLine,
    redrawCursor,
    truncated,
    partialLineCut,
    partialLineCutRanges,
    newlyCompletedCutLineOffsets,
    newCompleteLines,
    newlyCompletedLines
  }
}

// Redraw reaches only a suffix; window it and share untouched rows to avoid O(tail) work per TUI chunk.
const REDRAW_WINDOW_SAFETY_ROWS = 8

function appendNormalizedToMultilineTailBuffer(
  previousLines: TerminalLineRing,
  boundedPreviousPartialLine: string,
  normalizedChunk: string,
  previousPartialLineCutRanges: readonly RetainedCutRange[],
  previousRedrawCursor: RetainedTailRedrawCursor | null,
  owner?: TerminalLineRingOwner
): {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
  partialLineCutRanges: readonly RetainedCutRange[]
  newlyCompletedCutLineOffsets: number[]
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  const windowRows =
    maxUpwardCursorReach(
      normalizedChunk,
      previousRedrawCursor,
      previousLines.length - REDRAW_WINDOW_SAFETY_ROWS
    ) + REDRAW_WINDOW_SAFETY_ROWS
  if (windowRows >= previousLines.length) {
    const unwindowed = appendNormalizedToMultilineTailBufferUnwindowed(
      previousLines.toArray(),
      boundedPreviousPartialLine,
      normalizedChunk,
      previousPartialLineCutRanges,
      previousRedrawCursor,
      previousLines.cutRangeMap()
    )
    let nextLines = previousLines
    if (unwindowed.lines.length > 0 || nextLines.length > 0) {
      if (nextLines.isReadonlyEmpty) {
        nextLines = createTerminalLineRing({ trackSentinels: true, owner })
      }
      // Why nothing carries: an unwindowed redraw may rewrite any retained row. Both caps were
      // already applied inside the unwindowed builder.
      nextLines.replaceAll(
        unwindowed.lines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        null,
        true,
        unwindowed.lineCutRanges
      )
    }
    return {
      lines: nextLines,
      partialLine: unwindowed.partialLine,
      redrawCursor: unwindowed.redrawCursor,
      truncated: unwindowed.truncated,
      partialLineCut: unwindowed.partialLineCut,
      partialLineCutRanges: unwindowed.partialLineCutRanges,
      newlyCompletedCutLineOffsets: unwindowed.newlyCompletedCutLineOffsets,
      newCompleteLines: unwindowed.newCompleteLines,
      newlyCompletedLines: unwindowed.newlyCompletedLines
    }
  }
  const prefixLength = previousLines.length - windowRows
  const suffix = previousLines.sliceTail(windowRows)
  const windowed = appendNormalizedToMultilineTailBufferUnwindowed(
    suffix,
    boundedPreviousPartialLine,
    normalizedChunk,
    previousPartialLineCutRanges,
    previousRedrawCursor,
    suffixCutRanges(previousLines.cutRangeMap(), prefixLength)
  )
  const nextLines = previousLines.isReadonlyEmpty
    ? createTerminalLineRing({ trackSentinels: true, owner })
    : previousLines
  // Why replaceAll: once the window trimmed its leading rows, an unwindowed pass drops every prefix row too.
  const builtTruncated = windowed.droppedLeadingRows
    ? nextLines.replaceAll(
        windowed.lines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        null,
        true,
        windowed.lineCutRanges
      )
    : nextLines.replaceSuffix(
        prefixLength,
        windowed.lines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        trimTerminalLineRight(windowed.partialLine).length,
        windowed.lineCutRanges
      )
  return {
    lines: nextLines,
    partialLine: windowed.partialLine,
    redrawCursor: windowed.redrawCursor,
    truncated: windowed.truncated || builtTruncated,
    partialLineCut: windowed.partialLineCut,
    partialLineCutRanges: windowed.partialLineCutRanges,
    newlyCompletedCutLineOffsets: windowed.newlyCompletedCutLineOffsets,
    newCompleteLines: windowed.newCompleteLines,
    newlyCompletedLines: windowed.newlyCompletedLines
  }
}
