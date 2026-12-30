import { sliceTailAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import {
  createTerminalLineRing,
  TerminalLineRing,
  type TerminalLineRingOwner
} from './terminal-line-ring'
import {
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TAIL_CHARS,
  MAX_TAIL_LINES
} from './terminal-tail-limits'
import type { RetainedTailRedrawCursor } from './terminal-tail-redraw-buffer'
import { cutRangesEqual, type RetainedCutRange } from './terminal-tail-cut-ranges'

export type TerminalTailLineSource = TerminalLineRing | readonly string[]

export function tailLineAt(source: TerminalTailLineSource, index: number): string {
  return source instanceof TerminalLineRing ? source.at(index) : source[index]!
}

export function sliceTailLines(
  source: TerminalTailLineSource,
  start?: number,
  end?: number
): string[] {
  return source instanceof TerminalLineRing ? source.slice(start, end) : source.slice(start, end)
}

export function buildPreview(lines: TerminalTailLineSource, partialLine: string): string {
  const previewLines: string[] = []
  const collectVisibleLine = (line: string): void => {
    const trimmed = line.trim()
    if (trimmed.length > 0) {
      previewLines.push(trimmed)
    }
  }

  if (partialLine.length > 0) {
    collectVisibleLine(partialLine)
  }
  for (
    let index = lines.length - 1;
    index >= 0 && previewLines.length < MAX_PREVIEW_LINES;
    index--
  ) {
    collectVisibleLine(tailLineAt(lines, index))
  }
  previewLines.reverse()

  return sliceTailAtCodeUnitLimit(previewLines.join('\n'), MAX_PREVIEW_CHARS)
}

export function readTerminalTailPreview(record: {
  tailBuffer: TerminalTailLineSource
  tailPartialLine: string
  tailPreview: string | null
}): string {
  if (record.tailPreview === null) {
    record.tailPreview = buildPreview(record.tailBuffer, record.tailPartialLine)
  }
  return record.tailPreview
}

/**
 * Append completed lines into `previousLines`, mutating the ring in place unless it is the shared
 * readonly empty ring. Callers sharing a ring across records must detach diverged records first;
 * passing `owner` throws in test/e2e/dev builds and safely clones + warns in production.
 */
export function appendCompletedTerminalTranscript(
  previousLines: TerminalLineRing,
  previousCharacters: number,
  newlyCompletedLines: readonly string[],
  newCompleteLineCount: number,
  owner?: TerminalLineRingOwner
): { lines: TerminalLineRing; characters: number; truncated: boolean } {
  let lines = owner !== undefined ? previousLines.ensureWritableForOwner(owner) : previousLines
  if (newCompleteLineCount === 0) {
    return { lines, characters: previousCharacters, truncated: false }
  }

  const omittedNewLineCount = Math.max(0, newCompleteLineCount - newlyCompletedLines.length)
  if (lines.isReadonlyEmpty && (newlyCompletedLines.length > 0 || omittedNewLineCount > 0)) {
    lines = createTerminalLineRing({ trackSentinels: false, owner })
  }

  let evicted = false
  if (omittedNewLineCount > 0) {
    if (!lines.isReadonlyEmpty) {
      evicted = lines.replaceAll(newlyCompletedLines, MAX_TAIL_LINES, MAX_TAIL_CHARS, 0)
    }
  } else if (newlyCompletedLines.length > 0) {
    evicted = lines.append(newlyCompletedLines, MAX_TAIL_LINES, MAX_TAIL_CHARS, 0)
  }

  return {
    lines,
    characters: lines.totalChars,
    truncated: omittedNewLineCount > 0 || evicted
  }
}

type TailMirrorState = {
  lines: TerminalLineRing
  transcriptLines: TerminalLineRing
  partialLine: string
  pendingAnsi: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  cutLineNumbers: readonly number[]
  partialLineCutRanges: readonly RetainedCutRange[]
  linesTotal: number
}

function tailMirrorState(record: TailMirrorRecord): TailMirrorState {
  return {
    lines: record.tailBuffer,
    transcriptLines: record.tailTranscriptBuffer,
    partialLine: record.tailPartialLine,
    pendingAnsi: record.tailPendingAnsi,
    redrawCursor: record.tailRedrawCursor,
    truncated: record.tailTruncated,
    cutLineNumbers: record.tailCutLineNumbers,
    partialLineCutRanges: record.tailPartialLineCutRanges,
    linesTotal: record.tailLinesTotal
  }
}

export function tailStateMatches(left: TailMirrorState, snapshot: TailMirrorState): boolean {
  const { lines, transcriptLines, partialLine, pendingAnsi, redrawCursor, truncated } = left
  const { cutLineNumbers, partialLineCutRanges, linesTotal } = left
  if (
    partialLine !== snapshot.partialLine ||
    pendingAnsi !== snapshot.pendingAnsi ||
    !tailRedrawCursorsMatch(redrawCursor, snapshot.redrawCursor) ||
    truncated !== snapshot.truncated ||
    !cutLineNumbersEqual(cutLineNumbers, snapshot.cutLineNumbers) ||
    !cutRangesEqual(partialLineCutRanges, snapshot.partialLineCutRanges) ||
    linesTotal !== snapshot.linesTotal ||
    lines.length !== snapshot.lines.length ||
    transcriptLines.length !== snapshot.transcriptLines.length
  ) {
    return false
  }
  if (lines === snapshot.lines && transcriptLines === snapshot.transcriptLines) {
    return true
  }
  if (!lines.equals(snapshot.lines)) {
    return false
  }
  if (!transcriptLines.equals(snapshot.transcriptLines)) {
    return false
  }
  return true
}

function cutLineNumbersEqual(left: readonly number[], right: readonly number[]): boolean {
  return (
    left.length === right.length && left.every((lineNumber, index) => lineNumber === right[index])
  )
}

function tailRedrawCursorsMatch(
  left: RetainedTailRedrawCursor | null,
  right: RetainedTailRedrawCursor | null
): boolean {
  if (left === right) {
    return true
  }
  if (!left || !right) {
    return false
  }
  return left.rowFromEnd === right.rowFromEnd && left.column === right.column
}

type TailMirrorRecord = {
  tailBuffer: TerminalLineRing
  tailTranscriptBuffer: TerminalLineRing
  tailPartialLine: string
  tailPendingAnsi: string
  tailRedrawCursor: RetainedTailRedrawCursor | null
  tailTruncated: boolean
  tailLinesTotal: number
  tailCutLineNumbers: readonly number[]
  tailPartialLineCutRanges: readonly RetainedCutRange[]
}

/**
 * Determine which leaves mirror `pty` before `pty` mutates its rings in place, and clone any
 * shared ring on a diverged leaf so in-place PTY writes cannot alias it.
 */
export function prepareLeafTailMirrorMatches(
  pty: TailMirrorRecord,
  leaves: readonly TailMirrorRecord[]
): boolean[] {
  const snapshot = tailMirrorState(pty)
  const matches: boolean[] = []
  for (let index = 0; index < leaves.length; index += 1) {
    const leaf = leaves[index]!
    const matched = tailStateMatches(tailMirrorState(leaf), snapshot)
    matches.push(matched)
    if (!matched) {
      detachSharedTailRings(leaf, pty)
    }
  }
  return matches
}

/** Clone any mutable ring `target` shares with `other` before `target` or `other` mutates in place. */
export function detachSharedTailRings(
  target: Pick<TailMirrorRecord, 'tailBuffer' | 'tailTranscriptBuffer'>,
  other: Pick<TailMirrorRecord, 'tailBuffer' | 'tailTranscriptBuffer'>
): void {
  if (target.tailBuffer === other.tailBuffer && !target.tailBuffer.isReadonlyEmpty) {
    target.tailBuffer = other.tailBuffer.clone()
  }
  if (
    target.tailTranscriptBuffer === other.tailTranscriptBuffer &&
    !target.tailTranscriptBuffer.isReadonlyEmpty
  ) {
    target.tailTranscriptBuffer = other.tailTranscriptBuffer.clone()
  }
}

/** Build a populated ring from an existing line array (preserves untrimmed flag for redraw tests). */
export function createLineRingFromLines(
  lines: readonly string[],
  options: { trackSentinels?: boolean; rightTrimmed?: boolean; owner?: TerminalLineRingOwner } = {}
): TerminalLineRing {
  const ring = createTerminalLineRing(options)
  if (lines.length === 0) {
    return ring
  }
  const rightTrimmed =
    options.rightTrimmed ??
    lines.every(
      (line) =>
        line.charCodeAt(line.length - 1) !== 0x20 && line.charCodeAt(line.length - 1) !== 0x09
    )
  ring.append(
    lines,
    Math.max(MAX_TAIL_LINES, lines.length),
    Number.MAX_SAFE_INTEGER,
    null,
    rightTrimmed
  )
  return ring
}

/** Ensure `record` exclusively owns its mutable tail rings before in-place mutation. */
export function ensureOwnedTailRings(
  record: Pick<TailMirrorRecord, 'tailBuffer' | 'tailTranscriptBuffer'>
): void {
  if (!record.tailBuffer.isOwnedBy(record)) {
    record.tailBuffer = record.tailBuffer.clone()
  }
  if (!record.tailTranscriptBuffer.isOwnedBy(record)) {
    record.tailTranscriptBuffer = record.tailTranscriptBuffer.clone()
  }
}
