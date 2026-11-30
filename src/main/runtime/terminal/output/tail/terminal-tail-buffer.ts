import { containsTerminalVerticalLineControl } from '../terminal-ansi-normalization'
import { ownRetainedString } from '../../../../../shared/text/own-retained-string'
import { createTerminalLineRing, type TerminalLineRing } from './terminal-line-ring'
import {
  applyTerminalLineControls,
  processTerminalTailCompleteSegments,
  splitRetainedTerminalTailSegments,
  trimTerminalLineRight
} from './terminal-tail-line-controls'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES, MAX_TAIL_PARTIAL_CHARS } from './terminal-tail-limits'
import { maxUpwardCursorReach } from './terminal-tail-redraw-reach'
import {
  appendNormalizedToMultilineTailBufferUnwindowed,
  type RetainedTailRedrawCursor
} from './terminal-tail-redraw-buffer'

// Small well-packed chunks share one ~500 B string across rows; only own when a large chunk or heavy CR overwrite could pin excess memory.
const OWN_CHUNK_THRESHOLD_CHARS = 4096
const OWN_BACKING_RATIO = 4

/**
 * Append a normalized chunk into `previousLines` (mutating the ring in place unless it is the
 * shared empty singleton, in which case a new ring is returned).
 */
export function appendNormalizedToTailBuffer(
  previousLines: TerminalLineRing,
  previousPartialLine: string,
  normalizedChunk: string,
  previousRedrawCursor: RetainedTailRedrawCursor | null = null,
  normalizedHasVerticalControl?: boolean
): {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
} {
  if (normalizedChunk.length === 0) {
    return {
      lines: previousLines,
      partialLine: previousPartialLine,
      redrawCursor: previousRedrawCursor,
      truncated: false,
      newCompleteLines: 0,
      newlyCompletedLines: []
    }
  }

  // Why: fullscreen TUIs emit long newline-free redraw streams; keep the line transcript for pagination but bound partial-line work.
  const previousPartialWasCapped = previousPartialLine.length > MAX_TAIL_PARTIAL_CHARS
  const boundedPreviousPartialLine = previousPartialWasCapped
    ? previousPartialLine.slice(-MAX_TAIL_PARTIAL_CHARS)
    : previousPartialLine
  const combinedChunk =
    boundedPreviousPartialLine.length > 0
      ? `${boundedPreviousPartialLine}${normalizedChunk}`
      : normalizedChunk
  const hasVerticalControl =
    normalizedHasVerticalControl ?? containsTerminalVerticalLineControl(combinedChunk)
  if (previousRedrawCursor || hasVerticalControl) {
    return appendNormalizedToMultilineTailBuffer(
      previousLines,
      boundedPreviousPartialLine,
      normalizedChunk,
      previousPartialWasCapped,
      previousRedrawCursor
    )
  }

  // Why: status UIs redraw one line via CR/backspace/erase; retain the latest redraw segment instead of appending every spinner frame.
  const segments = splitRetainedTerminalTailSegments(combinedChunk)
  const pieces = processTerminalTailCompleteSegments(segments.completeSegments)
  let totalPieceChars = 0
  for (let index = 0; index < pieces.length; index += 1) {
    totalPieceChars += pieces[index]!.length
  }
  const shouldOwnLines =
    combinedChunk.length > OWN_CHUNK_THRESHOLD_CHARS ||
    (totalPieceChars > 0 && combinedChunk.length > totalPieceChars * OWN_BACKING_RATIO)
  const newlyCompletedLines: string[] = []
  for (let index = 0; index < pieces.length; index += 1) {
    const trimmed = trimTerminalLineRight(pieces[index]!)
    newlyCompletedLines.push(shouldOwnLines ? ownRetainedString(trimmed) : trimmed)
  }
  const partialResult = applyTerminalLineControls(segments.partialSegment)
  const nextPartialLine = trimTerminalLineRight(partialResult.text)
  const boundedNextPartial =
    nextPartialLine.length > MAX_TAIL_PARTIAL_CHARS
      ? nextPartialLine.slice(-MAX_TAIL_PARTIAL_CHARS)
      : nextPartialLine
  const retainedPartialLine =
    combinedChunk.length > OWN_CHUNK_THRESHOLD_CHARS ||
    (boundedNextPartial.length >= 13 &&
      combinedChunk.length > boundedNextPartial.length * OWN_BACKING_RATIO)
      ? ownRetainedString(boundedNextPartial)
      : boundedNextPartial
  const newCompleteLines = segments.completeLineCount
  const omittedNewCompleteLines = newCompleteLines - pieces.length

  // The plain path only ever appends, so the whole previous tail carries unless it was discarded.
  const carriesPreviousLines = newCompleteLines === 0 || omittedNewCompleteLines === 0
  // Why gated: a chunk that neither completes a line nor grows the partial cannot breach the
  // character cap, and re-checking it would evict on a tail that has not changed size.
  const charCapPartialChars =
    newCompleteLines > 0 || retainedPartialLine.length > previousPartialLine.length
      ? retainedPartialLine.length
      : null

  let nextLines = previousLines
  let builtTruncated = false
  if (carriesPreviousLines) {
    if (newlyCompletedLines.length > 0) {
      if (nextLines.isReadonlyEmpty) {
        nextLines = createTerminalLineRing({ trackSentinels: true })
      }
      builtTruncated = nextLines.append(
        newlyCompletedLines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        charCapPartialChars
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
      nextLines = createTerminalLineRing({ trackSentinels: true })
    }
    builtTruncated = nextLines.replaceAll(
      newlyCompletedLines,
      MAX_TAIL_LINES,
      MAX_TAIL_CHARS,
      charCapPartialChars
    )
  }

  const truncated =
    previousPartialWasCapped ||
    omittedNewCompleteLines > 0 ||
    nextPartialLine.length > MAX_TAIL_PARTIAL_CHARS ||
    builtTruncated

  const redrawCursor =
    !partialResult.hadControl || partialResult.cursorColumn === nextPartialLine.length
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
  previousPartialWasCapped: boolean,
  previousRedrawCursor: RetainedTailRedrawCursor | null
): {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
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
      previousPartialWasCapped,
      previousRedrawCursor
    )
    let nextLines = previousLines
    if (unwindowed.lines.length > 0 || nextLines.length > 0) {
      if (nextLines.isReadonlyEmpty) {
        nextLines = createTerminalLineRing({ trackSentinels: true })
      }
      // Why nothing carries: an unwindowed redraw may rewrite any retained row. Both caps were
      // already applied inside the unwindowed builder.
      nextLines.replaceAll(unwindowed.lines, MAX_TAIL_LINES, MAX_TAIL_CHARS, null)
    }
    return {
      ...unwindowed,
      lines: nextLines
    }
  }
  const prefixLength = previousLines.length - windowRows
  const suffix = previousLines.sliceTail(windowRows)
  const windowed = appendNormalizedToMultilineTailBufferUnwindowed(
    suffix,
    boundedPreviousPartialLine,
    normalizedChunk,
    previousPartialWasCapped,
    previousRedrawCursor
  )
  const nextLines = previousLines.isReadonlyEmpty
    ? createTerminalLineRing({ trackSentinels: true })
    : previousLines
  const builtTruncated = nextLines.replaceSuffix(
    prefixLength,
    windowed.lines,
    MAX_TAIL_LINES,
    MAX_TAIL_CHARS,
    windowed.partialLine.length
  )
  return {
    lines: nextLines,
    partialLine: windowed.partialLine,
    redrawCursor: windowed.redrawCursor,
    truncated: windowed.truncated || builtTruncated,
    newCompleteLines: windowed.newCompleteLines,
    newlyCompletedLines: windowed.newlyCompletedLines
  }
}
