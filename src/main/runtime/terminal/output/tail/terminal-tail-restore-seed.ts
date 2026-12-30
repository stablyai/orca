import { MAX_RESTORE_TAIL_SEED_CHARS } from '#shared/terminal/replay/terminal-scrollback-limits'
import { sliceTailAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { normalizeTerminalChunk } from '../terminal-ansi-normalization'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING,
  type TerminalLineRing
} from './terminal-line-ring'
import { appendNormalizedToTailBuffer } from './terminal-tail-buffer'
import { applyTerminalLineControls } from './terminal-tail-line-controls'
import { appendCompletedTerminalTranscript } from './terminal-tail-state'
import {
  EMPTY_CUT_RANGES,
  clipCutRanges,
  prefixCutRanges,
  type RetainedCutRange
} from './terminal-tail-cut-ranges'
import type { RetainedTailRedrawCursor } from './terminal-tail-redraw-buffer'

export type RestoredTerminalTailSeed = {
  lines: TerminalLineRing
  transcriptLines: TerminalLineRing
  transcriptChars: number
  partialLine: string
  pendingAnsi: string
  redrawCursor: RetainedTailRedrawCursor | null
  truncated: boolean
  cutLineNumbers: readonly number[]
  partialLineCutRanges: readonly RetainedCutRange[]
  linesTotal: number
  preview: string | null
}

export type RestorableTerminalTailRecord = {
  lastOutputAt: number | null
  tailBuffer: TerminalLineRing
  tailTranscriptBuffer: TerminalLineRing
  tailTranscriptChars: number
  tailPartialLine: string
  tailPendingAnsi: string
  tailRedrawCursor: RetainedTailRedrawCursor | null
  tailTruncated: boolean
  tailLinesTotal: number
  tailCutLineNumbers: readonly number[]
  tailPartialLineCutRanges: readonly RetainedCutRange[]
  tailPreview: string | null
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
  const lineOffset = Math.max(0, record.tailLinesTotal - seed.linesTotal)
  record.tailCutLineNumbers = seed.cutLineNumbers.map((lineNumber) => lineNumber + lineOffset)
  record.tailPartialLineCutRanges = seed.partialLineCutRanges
  // A terminal continuing a dormant pane's line cursors already counted these lines.
  record.tailLinesTotal = Math.max(record.tailLinesTotal, seed.linesTotal)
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

function restoreCutPartialRanges(
  cutPartialStart: boolean,
  normalizedText: string,
  partialLine: string
): readonly RetainedCutRange[] {
  if (!cutPartialStart || partialLine.length === 0) {
    return EMPTY_CUT_RANGES
  }
  return clipCutRanges(
    applyTerminalLineControls(normalizedText, prefixCutRanges(normalizedText.length))
      .cutContentRanges,
    partialLine.length
  )
}

export function buildRestoredTerminalTailSeed(text: string): RestoredTerminalTailSeed | null {
  let bounded = text
  let sliced = false
  let cutPartialStart = false
  if (bounded.length > MAX_RESTORE_TAIL_SEED_CHARS) {
    bounded = sliceTailAtCodeUnitLimit(bounded, MAX_RESTORE_TAIL_SEED_CHARS)
    // A sliced suffix may start mid-escape; restart after a whole line ending (CRs then LF) to avoid a phantom blank row.
    const anchor = /\r+\n?|\n/.exec(bounded)
    if (anchor) {
      bounded = bounded.slice(anchor.index + anchor[0].length)
    } else {
      cutPartialStart = true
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
  const restoreCutRanges = restoreCutPartialRanges(
    cutPartialStart,
    normalized.text,
    tail.partialLine
  )
  const partialLineCutRanges =
    tail.partialLineCutRanges.length > 0 ? tail.partialLineCutRanges : restoreCutRanges
  return {
    lines: tail.lines,
    transcriptLines: transcript.lines,
    transcriptChars: transcript.characters,
    partialLine: tail.partialLine,
    pendingAnsi: normalized.pendingAnsi,
    redrawCursor: tail.redrawCursor,
    truncated: sliced || tail.truncated || transcript.truncated,
    cutLineNumbers: [
      ...tail.newlyCompletedCutLineOffsets,
      ...(partialLineCutRanges.length > 0 ? [tail.newCompleteLines] : [])
    ],
    partialLineCutRanges,
    linesTotal: tail.newCompleteLines,
    preview: null
  }
}
