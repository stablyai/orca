import { createTerminalLineRing, TerminalLineRing } from './terminal-line-ring'
import {
  MAX_PREVIEW_CHARS,
  MAX_PREVIEW_LINES,
  MAX_TAIL_CHARS,
  MAX_TAIL_LINES
} from './terminal-tail-limits'
import type { RetainedTailRedrawCursor } from './terminal-tail-redraw-buffer'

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

  const preview = previewLines.join('\n')
  return preview.length > MAX_PREVIEW_CHARS
    ? preview.slice(preview.length - MAX_PREVIEW_CHARS)
    : preview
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

export function appendCompletedTerminalTranscript(
  previousLines: TerminalLineRing,
  previousCharacters: number,
  newlyCompletedLines: readonly string[],
  newCompleteLineCount: number
): { lines: TerminalLineRing; characters: number; truncated: boolean } {
  if (newCompleteLineCount === 0) {
    return { lines: previousLines, characters: previousCharacters, truncated: false }
  }

  const omittedNewLineCount = Math.max(0, newCompleteLineCount - newlyCompletedLines.length)
  let lines = previousLines
  if (lines.isReadonlyEmpty && (newlyCompletedLines.length > 0 || omittedNewLineCount > 0)) {
    lines = createTerminalLineRing({ trackSentinels: false })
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

export function tailStateMatches(
  lines: TerminalLineRing,
  transcriptLines: TerminalLineRing,
  partialLine: string,
  pendingAnsi: string,
  redrawCursor: RetainedTailRedrawCursor | null,
  truncated: boolean,
  linesTotal: number,
  snapshot: {
    lines: TerminalLineRing
    transcriptLines: TerminalLineRing
    partialLine: string
    pendingAnsi: string
    redrawCursor: RetainedTailRedrawCursor | null
    truncated: boolean
    linesTotal: number
  }
): boolean {
  if (
    partialLine !== snapshot.partialLine ||
    pendingAnsi !== snapshot.pendingAnsi ||
    !tailRedrawCursorsMatch(redrawCursor, snapshot.redrawCursor) ||
    truncated !== snapshot.truncated ||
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

export function buildTailLines(lines: TerminalTailLineSource, partialLine: string): string[] {
  const array = lines instanceof TerminalLineRing ? lines.toArray() : lines
  return partialLine.length > 0 ? [...array, partialLine] : [...array]
}

type TailMirrorRecord = {
  tailBuffer: TerminalLineRing
  tailTranscriptBuffer: TerminalLineRing
  tailPartialLine: string
  tailPendingAnsi: string
  tailRedrawCursor: RetainedTailRedrawCursor | null
  tailTruncated: boolean
  tailLinesTotal: number
}

/**
 * Determine which leaves mirror `pty` before `pty` mutates its rings in place, and clone any
 * shared ring on a diverged leaf so in-place PTY writes cannot alias it.
 */
export function prepareLeafTailMirrorMatches(
  pty: TailMirrorRecord,
  leaves: readonly TailMirrorRecord[]
): boolean[] {
  const snapshot = {
    lines: pty.tailBuffer,
    transcriptLines: pty.tailTranscriptBuffer,
    partialLine: pty.tailPartialLine,
    pendingAnsi: pty.tailPendingAnsi,
    redrawCursor: pty.tailRedrawCursor,
    truncated: pty.tailTruncated,
    linesTotal: pty.tailLinesTotal
  }
  const matches: boolean[] = []
  for (let index = 0; index < leaves.length; index += 1) {
    const leaf = leaves[index]!
    const matched = tailStateMatches(
      leaf.tailBuffer,
      leaf.tailTranscriptBuffer,
      leaf.tailPartialLine,
      leaf.tailPendingAnsi,
      leaf.tailRedrawCursor,
      leaf.tailTruncated,
      leaf.tailLinesTotal,
      snapshot
    )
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
