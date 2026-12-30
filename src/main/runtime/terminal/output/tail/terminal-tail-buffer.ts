import { containsTerminalVerticalLineControl } from '../terminal-ansi-normalization'
import { ownRetainedString } from '#shared/text/own-retained-string'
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
  splitRetainedTerminalTailSegments
} from './terminal-tail-line-controls'
import {
  RetainedTerminalPartial,
  trimTerminalPartialLine,
  type TerminalPartialLine
} from './terminal-tail-partial-line'
import { MAX_TAIL_CHARS, MAX_TAIL_LINES } from './terminal-tail-limits'
import { maxUpwardCursorReach } from './terminal-tail-redraw-reach'
import {
  appendNormalizedToMultilineTailBufferUnwindowed,
  type RetainedTailRedrawCursor
} from './terminal-tail-redraw-buffer'

type TailBufferAppendResult = {
  lines: TerminalLineRing
  partialLine: TerminalPartialLine
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  newCompleteLines: number
  newlyCompletedLines: string[]
  clippedCompleteOffsets?: number[]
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
  previousPartialLine: TerminalPartialLine,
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

  const hasEscape = normalizedChunk.includes('\x1b')
  const hasLineControl =
    hasEscape || normalizedChunk.includes('\r') || normalizedChunk.includes('\b')
  if (previousRedrawCursor || hasLineControl) {
    const hasVerticalControl =
      normalizedHasVerticalControl ??
      (hasEscape && containsTerminalVerticalLineControl(normalizedChunk))
    const hasZshMarkEnd = normalizedChunk.includes('\r \r')
    // A single-line CR redraw starts fresh, so its discarded prefix need never be materialized.
    const startsWithReset =
      !previousRedrawCursor &&
      !hasVerticalControl &&
      !hasZshMarkEnd &&
      normalizedChunk.startsWith('\r')
    const previousText = startsWithReset
      ? ''
      : typeof previousPartialLine === 'string'
        ? previousPartialLine
        : previousPartialLine.text()
    const cursorIsAtEnd =
      !previousRedrawCursor ||
      (previousRedrawCursor.rowFromEnd === 0 && previousRedrawCursor.column === previousText.length)
    if (cursorIsAtEnd && hasZshMarkEnd) {
      const combinedChunk = previousText + normalizedChunk
      const brokenChunk = breakZshUnfinishedLines(combinedChunk)
      if (brokenChunk !== combinedChunk) {
        const keepsPartial = brokenChunk.startsWith(previousText)
        return appendNormalizedToTailBuffer(
          targetLines,
          keepsPartial ? previousPartialLine : '',
          keepsPartial ? brokenChunk.slice(previousText.length) : brokenChunk,
          keepsPartial ? previousRedrawCursor : null,
          normalizedHasVerticalControl,
          owner
        )
      }
    }
    if (previousRedrawCursor || hasVerticalControl) {
      return appendNormalizedToMultilineTailBuffer(
        targetLines,
        previousText,
        normalizedChunk,
        typeof previousPartialLine !== 'string' && previousPartialLine.clipped,
        previousRedrawCursor,
        owner
      )
    }
    return appendTailSegments(
      targetLines,
      startsWithReset ? '' : previousPartialLine,
      normalizedChunk,
      owner,
      previousText
    )
  }

  return appendTailSegments(targetLines, previousPartialLine, normalizedChunk, owner)
}

function appendTailSegments(
  lines: TerminalLineRing,
  previousPartialLine: TerminalPartialLine,
  chunk: string,
  owner?: TerminalLineRingOwner,
  controlPrefix?: string
): TailBufferAppendResult {
  const plain = controlPrefix === undefined
  const { completeSegments, partialSegment, completeLineCount } = splitRetainedTerminalTailSegments(
    plain ? chunk : controlPrefix + chunk
  )
  let segments = completeSegments
  let partial: RetainedTerminalPartial
  let redrawCursor: RetainedTailRedrawCursor | null = null

  const keepsFirstLine = completeLineCount === segments.length
  const previousClipped = typeof previousPartialLine !== 'string' && previousPartialLine.clipped
  let firstLineClipped = keepsFirstLine && previousClipped
  if (plain) {
    if (keepsFirstLine && segments.length > 0 && previousPartialLine !== '') {
      const firstLine = RetainedTerminalPartial.complete(previousPartialLine, segments[0]!)
      segments[0] = firstLine.text
      firstLineClipped = firstLine.clipped
    }
    partial = RetainedTerminalPartial.append(
      completeLineCount === 0 ? previousPartialLine : '',
      partialSegment
    )
  } else {
    const result = applyTerminalLineControls(
      partialSegment,
      completeLineCount === 0 && previousClipped
    )
    const retained = result.hadControl ? retainPartialLineBlanks(result.text) : result.text
    if (result.hadControl) {
      partial = RetainedTerminalPartial.fromRedraw(retained, result.clipped)
      if (!isDefaultTailCursor(retained, result.cursorColumn)) {
        redrawCursor = { rowFromEnd: 0, column: result.cursorColumn }
      }
    } else {
      partial = RetainedTerminalPartial.append('', retained)
    }
  }

  const consumed = consumeTerminalTailCompleteSegments(segments, plain, firstLineClipped)
  const newlyCompletedLines = consumed.lines
  const clippedCompleteOffsets = consumed.clippedOffsets
  for (let index = 0; index < newlyCompletedLines.length; index += 1) {
    newlyCompletedLines[index] = ownRetainedString(newlyCompletedLines[index]!)
  }
  const omittedCompleteLines = completeLineCount > newlyCompletedLines.length
  const partialChars = partial.contentLength
  if (lines.isReadonlyEmpty && newlyCompletedLines.length > 0) {
    lines = createTerminalLineRing({ trackSentinels: true, owner })
  }
  const evicted =
    !lines.isReadonlyEmpty &&
    (omittedCompleteLines
      ? lines.replaceAll(
          newlyCompletedLines,
          MAX_TAIL_LINES,
          MAX_TAIL_CHARS,
          partialChars,
          true,
          clippedCompleteOffsets
        )
      : (newlyCompletedLines.length > 0 || lines.totalChars + partialChars > MAX_TAIL_CHARS) &&
        lines.append(
          newlyCompletedLines,
          MAX_TAIL_LINES,
          MAX_TAIL_CHARS,
          partialChars,
          true,
          clippedCompleteOffsets
        ))

  return {
    lines,
    partialLine: partial.isEmptyPlain ? '' : partial,
    redrawCursor,
    truncated:
      partial.clipped || omittedCompleteLines || evicted || clippedCompleteOffsets.length > 0,
    newCompleteLines: completeLineCount,
    newlyCompletedLines,
    ...(clippedCompleteOffsets.length > 0 ? { clippedCompleteOffsets } : {})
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
): TailBufferAppendResult {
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
      newlyCompletedLines: unwindowed.newlyCompletedLines,
      ...(unwindowed.clippedCompleteOffsets
        ? { clippedCompleteOffsets: unwindowed.clippedCompleteOffsets }
        : {})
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
        trimTerminalPartialLine(windowed.partialLine).length
      )
  return {
    lines: nextLines,
    partialLine: windowed.partialLine,
    redrawCursor: windowed.redrawCursor,
    truncated: windowed.truncated || builtTruncated,
    newCompleteLines: windowed.newCompleteLines,
    newlyCompletedLines: windowed.newlyCompletedLines,
    ...(windowed.clippedCompleteOffsets
      ? { clippedCompleteOffsets: windowed.clippedCompleteOffsets }
      : {})
  }
}
