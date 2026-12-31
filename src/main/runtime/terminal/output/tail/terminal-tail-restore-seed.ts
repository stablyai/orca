import { MAX_RESTORE_TAIL_SEED_CHARS } from '#shared/terminal/replay/terminal-scrollback-limits'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING,
  type TerminalLineRing
} from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { appendCompletedTerminalTranscript } from './terminal-tail-state'
import type { RetainedTailRedrawCursor } from './terminal-tail-redraw-buffer'

export type RestoredTerminalTailSeed = {
  lines: TerminalLineRing
  transcriptLines: TerminalLineRing
  transcriptChars: number
  partialLine: string
  pendingAnsi: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  linesTotal: number
  preview: string | null
}

type RestorableTerminalTailRecord = {
  lastOutputAt: number | null
  tailBuffer: TerminalLineRing
  tailTranscriptBuffer: TerminalLineRing
  tailTranscriptChars: number
  tailPartialLine: string
  tailPendingAnsi: string
  tailRedrawCursor: RetainedTailRedrawCursor | null
  tailTruncated: boolean
  tailLinesTotal: number
  tailPreview: string | null
}

/** Positions given out before the saved text is joined count from here: no line count gets this far,
 *  and a million lines a second for 200 years still leaves them safe integers. */
export const UNJOINED_LINES_START = 1e15

/** `position` in the range `linesTotal` counts in. After the join, one from before it means the oldest line. */
export function linePositionIn(linesTotal: number, position: number): number {
  const early = position >= UNJOINED_LINES_START
  if (early === linesTotal >= UNJOINED_LINES_START) {
    return position
  }
  return early ? 0 : position + UNJOINED_LINES_START
}

export function restoredTerminalTailSeedAllowed(record: RestorableTerminalTailRecord): boolean {
  return (
    record.lastOutputAt === null &&
    (record.tailPreview === null || record.tailPreview.length === 0) &&
    record.tailBuffer.length === 0 &&
    record.tailPartialLine.length === 0
  )
}

// Deliberately untouched: historical bytes must not read as fresh activity or a live wait signal.
export function applyRestoredTerminalTailSeed(
  record: RestorableTerminalTailRecord,
  seed: RestoredTerminalTailSeed,
  options: { cloneRings?: boolean; claimOwner?: boolean } = {}
): void {
  let lines = options.cloneRings ? seed.lines.clone() : seed.lines
  let transcriptLines = options.cloneRings ? seed.transcriptLines.clone() : seed.transcriptLines
  if (options.claimOwner) {
    lines = lines.ensureWritableForOwner(record)
    transcriptLines = transcriptLines.ensureWritableForOwner(record)
  }
  record.tailBuffer = lines
  record.tailTranscriptBuffer = transcriptLines
  record.tailTranscriptChars = seed.transcriptChars
  record.tailPartialLine = seed.partialLine
  record.tailPendingAnsi = seed.pendingAnsi
  record.tailRedrawCursor = seed.redrawCursor
  record.tailTruncated = seed.truncated
  // A terminal continuing a dormant pane's line cursors already counted these lines.
  record.tailLinesTotal = Math.max(record.tailLinesTotal % UNJOINED_LINES_START, seed.linesTotal)
  record.tailPreview = seed.preview
}

/** Apply `seed` to eligible PTY/leaf targets, cloning rings if multiple independent leaves take it without the PTY. */
export function applyRestoredTerminalTailSeedToTargets(
  pty: RestorableTerminalTailRecord | null,
  leaves: readonly RestorableTerminalTailRecord[],
  seed: RestoredTerminalTailSeed
): boolean {
  let seedAttachedToPty = false
  if (pty && restoredTerminalTailSeedAllowed(pty)) {
    applyRestoredTerminalTailSeed(pty, seed, { claimOwner: true })
    seedAttachedToPty = true
  }
  let assignedToLeafWithoutPty = false
  for (const leaf of leaves) {
    if (restoredTerminalTailSeedAllowed(leaf)) {
      applyRestoredTerminalTailSeed(leaf, seed, {
        cloneRings: !seedAttachedToPty && assignedToLeafWithoutPty,
        claimOwner: !seedAttachedToPty
      })
      assignedToLeafWithoutPty = true
    }
  }
  return seedAttachedToPty
}

export function buildRestoredTerminalTailSeed(text: string): RestoredTerminalTailSeed | null {
  let bounded = text
  let sliced = false
  if (bounded.length > MAX_RESTORE_TAIL_SEED_CHARS) {
    bounded = sliceTailAtCodeUnitLimit(bounded, MAX_RESTORE_TAIL_SEED_CHARS)
    // A sliced suffix may start mid-escape; restart after a whole line ending (CRs then LF) to avoid a phantom blank row.
    const anchor = /\r+\n?|\n/.exec(bounded)
    if (anchor) {
      bounded = bounded.slice(anchor.index + anchor[0].length)
    }
    sliced = true
  }
  // Why: the live-path pipeline, so seeded records equal what streaming the
  // same bytes through onPtyData would have produced.
  const normalized = normalizeTerminalChunk(bounded)
  const tail = appendNormalizedToTailBuffer(
    EMPTY_TAIL_LINE_RING,
    '',
    normalized.text,
    null,
    normalized.hasVerticalControl
  )
  if (tail.lines.length === 0 && tail.partialLine.length === 0) {
    return null
  }
  const transcript = appendCompletedTerminalTranscript(
    EMPTY_TRANSCRIPT_LINE_RING,
    0,
    tail.newlyCompletedLines,
    tail.newCompleteLines
  )
  return {
    lines: tail.lines,
    transcriptLines: transcript.lines,
    transcriptChars: transcript.characters,
    partialLine: tail.partialLine,
    pendingAnsi: normalized.pendingAnsi,
    redrawCursor: tail.redrawCursor,
    truncated: sliced || tail.truncated || transcript.truncated,
    linesTotal: tail.newCompleteLines,
    preview: null
  }
}
