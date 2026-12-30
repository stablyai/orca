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

type TailBufferAppendResult = {
  lines: TerminalLineRing
  partialLine: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
}

// Retained partials hold no line controls; compact only past twice the budget so plain appends stay O(chunk).
const PLAIN_PARTIAL_COMPACT_CHARS = 2 * MAX_TAIL_CHARS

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
  owner?: TerminalLineRingOwner
): TailBufferAppendResult {
  const targetLines =
    owner !== undefined ? previousLines.ensureWritableForOwner(owner) : previousLines
  if (normalizedChunk.length === 0) {
    return {
      lines: targetLines,
      partialLine: previousPartialLine,
      redrawCursor: previousRedrawCursor,
      truncated: false,
      newCompleteLines: 0,
      newlyCompletedLines: []
    }
  }

  if (
    previousRedrawCursor === null &&
    !(normalizedHasVerticalControl ?? containsTerminalVerticalLineControl(normalizedChunk)) &&
    !normalizedChunk.includes('\n') &&
    !normalizedChunk.includes('\r') &&
    !normalizedChunk.includes('\u001b') &&
    !normalizedChunk.includes('\b')
  ) {
    return appendPlainPartialToTailBuffer(
      targetLines,
      previousPartialLine,
      normalizedChunk,
      previousPartialLine.length > MAX_TAIL_CHARS
    )
  }

  const boundedPreviousPartialLine = sliceTailAtCodeUnitLimit(previousPartialLine, MAX_TAIL_CHARS)
  // Why: report truncation only when the previous partial lost its prefix to the MAX_TAIL_CHARS bound.
  const previousPartialWasCapped = previousPartialLine.length > boundedPreviousPartialLine.length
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
      return appendNormalizedToTailBuffer(
        targetLines,
        keepsPartial ? boundedPreviousPartialLine : '',
        keepsPartial ? brokenChunk.slice(boundedPreviousPartialLine.length) : brokenChunk,
        keepsPartial ? previousRedrawCursor : null,
        normalizedHasVerticalControl,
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
      previousPartialWasCapped,
      previousRedrawCursor,
      owner
    )
  }

  // Why: status UIs redraw one line via CR/backspace/erase; retain the latest redraw segment instead of appending every spinner frame.
  const segments = splitRetainedTerminalTailSegments(combinedChunk)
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
  const partialResult = applyTerminalLineControls(segments.partialSegment)
  // Why: plain lines up to MAX_TAIL_CHARS keep their blanks and start across chunks; only TUI redraw partials cap at 4k.
  const partialCharLimit = partialResult.hadControl ? MAX_TAIL_PARTIAL_CHARS : MAX_TAIL_CHARS
  const nextPartialLine = retainPartialLineBlanks(partialResult.text, partialCharLimit)
  const boundedNextPartial = sliceTailAtCodeUnitLimit(nextPartialLine, partialCharLimit)
  const retainedPartialLine = ownRetainedString(boundedNextPartial)
  const newCompleteLines = segments.completeLineCount
  const omittedNewCompleteLines = newCompleteLines - newlyCompletedLines.length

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
      nextLines = createTerminalLineRing({ trackSentinels: true, owner })
    }
    builtTruncated = nextLines.replaceAll(
      newlyCompletedLines,
      MAX_TAIL_LINES,
      MAX_TAIL_CHARS,
      charCapPartialChars
    )
  }

  const truncated =
    previousPartialLine.length > MAX_TAIL_CHARS ||
    omittedNewCompleteLines > 0 ||
    nextPartialLine.length > partialCharLimit ||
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
    newCompleteLines,
    newlyCompletedLines
  }
}

function appendPlainPartialToTailBuffer(
  targetLines: TerminalLineRing,
  previousPartialLine: string,
  normalizedChunk: string,
  previousPartialWasCapped: boolean
): TailBufferAppendResult {
  // Own each small piece so the ConsString never pins a large parent chunk; join is O(1) until compaction.
  const piece = ownRetainedString(normalizedChunk)
  let retainedPartialLine =
    previousPartialLine.length === 0 ? piece : `${previousPartialLine}${piece}`
  const overBudget = retainedPartialLine.length > MAX_TAIL_CHARS
  if (retainedPartialLine.length > PLAIN_PARTIAL_COMPACT_CHARS) {
    const trimmed = trimTerminalLineRight(retainedPartialLine)
    retainedPartialLine = ownRetainedString(sliceTailAtCodeUnitLimit(trimmed, MAX_TAIL_CHARS))
  }
  // Never charCodeAt a growing ConsString: V8 flattens the whole rope on character reads.
  const builtTruncated =
    targetLines.length > 0
      ? targetLines.append(
          [],
          MAX_TAIL_LINES,
          MAX_TAIL_CHARS,
          Math.min(retainedPartialLine.length, MAX_TAIL_CHARS)
        )
      : false
  return {
    lines: targetLines,
    partialLine: retainedPartialLine,
    redrawCursor: null,
    truncated: previousPartialWasCapped || overBudget || builtTruncated,
    newCompleteLines: 0,
    newlyCompletedLines: []
  }
}

// Redraw reaches only a suffix; window it and share untouched rows to avoid O(tail) work per TUI chunk.
const REDRAW_WINDOW_SAFETY_ROWS = 8

function appendNormalizedToMultilineTailBuffer(
  previousLines: TerminalLineRing,
  boundedPreviousPartialLine: string,
  normalizedChunk: string,
  previousPartialWasCapped: boolean,
  previousRedrawCursor: RetainedTailRedrawCursor | null,
  owner?: TerminalLineRingOwner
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
        nextLines = createTerminalLineRing({ trackSentinels: true, owner })
      }
      // Why nothing carries: an unwindowed redraw may rewrite any retained row. Both caps were
      // already applied inside the unwindowed builder.
      nextLines.replaceAll(unwindowed.lines, MAX_TAIL_LINES, MAX_TAIL_CHARS, null)
    }
    return {
      lines: nextLines,
      partialLine: unwindowed.partialLine,
      redrawCursor: unwindowed.redrawCursor,
      truncated: unwindowed.truncated,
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
    previousPartialWasCapped,
    previousRedrawCursor
  )
  const nextLines = previousLines.isReadonlyEmpty
    ? createTerminalLineRing({ trackSentinels: true, owner })
    : previousLines
  // Why replaceAll: once the window trimmed its leading rows, an unwindowed pass drops every prefix row too.
  const builtTruncated = windowed.droppedLeadingRows
    ? nextLines.replaceAll(windowed.lines, MAX_TAIL_LINES, MAX_TAIL_CHARS, null)
    : nextLines.replaceSuffix(
        prefixLength,
        windowed.lines,
        MAX_TAIL_LINES,
        MAX_TAIL_CHARS,
        trimTerminalLineRight(windowed.partialLine).length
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
