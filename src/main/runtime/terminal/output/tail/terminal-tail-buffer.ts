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

function partialLineCutLength(
  previousPartialWasCut: boolean,
  newCompleteLines: number,
  previousPartialLength: number
): number {
  return previousPartialWasCut && newCompleteLines === 0 ? previousPartialLength : 0
}

function completedCutLineOffsets(
  previousPartialWasCut: boolean,
  newCompleteLines: number,
  omittedNewCompleteLines: number,
  firstCompletedRaw: string | undefined,
  previousPartialLength: number
): number[] {
  if (
    !previousPartialWasCut ||
    newCompleteLines === 0 ||
    omittedNewCompleteLines > 0 ||
    firstCompletedRaw === undefined
  ) {
    return []
  }
  return applyTerminalLineControls(firstCompletedRaw, previousPartialLength).cutContentSurvived
    ? [0]
    : []
}

function partialLineCutSurvived(
  previousPartialWasCut: boolean,
  newCompleteLines: number,
  partialResult: { cutContentSurvived: boolean }
): boolean {
  return previousPartialWasCut && newCompleteLines === 0 && partialResult.cutContentSurvived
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

function survivingPartialWasCut(
  previousPartialWasCut: boolean,
  keepsPartial: boolean,
  survivingPrefixLength: number
): boolean {
  return previousPartialWasCut && (keepsPartial || survivingPrefixLength > 0)
}

function cutIndexesInCompletedLines(offsets: readonly number[], omittedLines: number): number[] {
  const indexes: number[] = []
  for (const offset of offsets) {
    const index = offset - omittedLines
    if (index >= 0) {
      indexes.push(index)
    }
  }
  return indexes
}

function suffixCompletedCutRows(
  previousCompletedCutRows: readonly number[],
  prefixLength: number
): number[] {
  if (previousCompletedCutRows.length === 0) {
    return []
  }
  return previousCompletedCutRows
    .filter((row) => row >= prefixLength)
    .map((row) => row - prefixLength)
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
  previousPartialLineCut = false,
  owner?: TerminalLineRingOwner
): {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
  newlyCompletedCutLineOffsets: number[]
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  const targetLines =
    owner !== undefined ? previousLines.ensureWritableForOwner(owner) : previousLines
  if (normalizedChunk.length === 0) {
    return {
      lines: targetLines,
      partialLine: previousPartialLine,
      redrawCursor: previousRedrawCursor,
      truncated: false,
      partialLineCut: previousPartialLineCut,
      newlyCompletedCutLineOffsets: [],
      newCompleteLines: 0,
      newlyCompletedLines: []
    }
  }

  // Why: fullscreen TUIs emit long newline-free redraw streams; keep the line transcript for pagination but bound partial-line work.
  const previousPartialWasCapped = previousPartialLine.length > MAX_TAIL_PARTIAL_CHARS
  const previousPartialWasCut = previousPartialLineCut || previousPartialWasCapped
  const boundedPreviousPartialLine = sliceTailAtCodeUnitLimit(
    previousPartialLine,
    MAX_TAIL_PARTIAL_CHARS
  )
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
        survivingPartialWasCut(previousPartialWasCut, keepsPartial, survivingPrefixLength),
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
      previousPartialWasCut,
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
    partialLineCutLength(
      previousPartialWasCut,
      segments.completeLineCount,
      boundedPreviousPartialLine.length
    )
  )
  const nextPartialLine = retainPartialLineBlanks(partialResult.text)
  const boundedNextPartial = sliceTailAtCodeUnitLimit(nextPartialLine, MAX_TAIL_PARTIAL_CHARS)
  const retainedPartialLine = ownRetainedString(boundedNextPartial)
  const newCompleteLines = segments.completeLineCount
  const omittedNewCompleteLines = newCompleteLines - newlyCompletedLines.length
  const newlyCompletedCutLineOffsets = completedCutLineOffsets(
    previousPartialWasCut,
    newCompleteLines,
    omittedNewCompleteLines,
    firstCompletedRaw,
    boundedPreviousPartialLine.length
  )
  const partialLineCut =
    nextPartialLine.length > MAX_TAIL_PARTIAL_CHARS ||
    partialLineCutSurvived(previousPartialWasCut, newCompleteLines, partialResult)
  const newlyCompletedCutLineIndexes = cutIndexesInCompletedLines(
    newlyCompletedCutLineOffsets,
    omittedNewCompleteLines
  )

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
        newlyCompletedCutLineIndexes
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
      newlyCompletedCutLineIndexes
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
  previousPartialLineCut: boolean,
  previousRedrawCursor: RetainedTailRedrawCursor | null,
  owner?: TerminalLineRingOwner
): {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  partialLineCut: boolean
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
      previousPartialLineCut,
      previousRedrawCursor,
      previousLines.cutIndexes()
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
        unwindowed.lineCutIndexes
      )
    }
    return {
      lines: nextLines,
      partialLine: unwindowed.partialLine,
      redrawCursor: unwindowed.redrawCursor,
      truncated: unwindowed.truncated,
      partialLineCut: unwindowed.partialLineCut,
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
    previousPartialLineCut,
    previousRedrawCursor,
    suffixCompletedCutRows(previousLines.cutIndexes(), prefixLength)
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
        windowed.lineCutIndexes
      )
    : nextLines.replaceSuffix(
        prefixLength,
        windowed.lines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        trimTerminalLineRight(windowed.partialLine).length,
        windowed.lineCutIndexes
      )
  return {
    lines: nextLines,
    partialLine: windowed.partialLine,
    redrawCursor: windowed.redrawCursor,
    truncated: windowed.truncated || builtTruncated,
    partialLineCut: windowed.partialLineCut,
    newlyCompletedCutLineOffsets: windowed.newlyCompletedCutLineOffsets,
    newCompleteLines: windowed.newCompleteLines,
    newlyCompletedLines: windowed.newlyCompletedLines
  }
}
