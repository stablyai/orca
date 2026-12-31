import { TerminalCommandPaint } from '../input/terminal-command-paint'
import { observeTerminalCommandPaint } from '../input/terminal-command-paint-record'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  computeTerminalTailWaitState,
  tailGainedNewerBlockedReason
} from '../wait/terminal-wait-tail-state'
import type { PtyOutputIngestionDeps } from './pty-output-ingestion-contract'
import type { PublishedTerminalOutput } from './terminal-published-output-ring'
import type { ShellCommandMarks } from './shell-command-marks'
import { appendNormalizedToTailBuffer } from './tail/terminal-tail-buffer'
import {
  appendCompletedTerminalTranscript,
  detachSharedTailRings,
  ensureOwnedTailRings,
  prepareLeafTailMirrorMatches,
  readTerminalTailPreview
} from './tail/terminal-tail-state'
import { normalizeTerminalChunk, PENDING_CURSOR_JUMP } from './terminal-ansi-normalization'

type OutputChunk = PublishedTerminalOutput & { ptyId: string; at: number }
type NormalizedChunk = ReturnType<typeof normalizeTerminalChunk>

/** The escape the live output is inside of. While saved text covers it, the stored lines can end in another. */
function livePendingAnsi(
  { tailSeed, tailPendingAnsi }: RuntimePtyWorktreeRecord,
  { seq, rawLength }: Pick<OutputChunk, 'seq' | 'rawLength'>
): string {
  return tailSeed && tailSeed.through > seq - rawLength ? tailSeed.livePendingAnsi : tailPendingAnsi
}

/** Appends each chunk to the last lines kept for a terminal, and to those of the panes showing it. */
export class TerminalChunkTails {
  constructor(
    private readonly deps: Pick<
      PtyOutputIngestionDeps,
      'window' | 'records' | 'input' | 'output' | 'registry'
    >,
    private readonly shellCommandMarks: ShellCommandMarks
  ) {}

  record(chunk: OutputChunk): void {
    const { records, registry } = this.deps
    const { ptyId, data } = chunk
    const pty = registry().ensurePtyRecord(ptyId)
    const leaves = records.getLeavesForPty(ptyId)
    const pendingAnsiBefore = pty && livePendingAnsi(pty, chunk)
    // Compared before the PTY's tail moves on.
    const mirrorsPty = pty && leaves.length > 0 ? prepareLeafTailMirrorMatches(pty, leaves) : null
    const normalized = pty ? this.appendToPty(pty, chunk) : null
    for (const [index, leaf] of leaves.entries()) {
      this.markPaneAlive(leaf, pty, chunk)
      if (pty && mirrorsPty?.[index]) {
        this.copyTailToLeaf(leaf, pty)
        continue
      }
      for (const other of leaves.slice(index + 1)) {
        detachSharedTailRings(leaf, other)
      }
      ensureOwnedTailRings(leaf)
      // The same carried escape prefix normalizes the same chunk identically.
      const reusable = pendingAnsiBefore === leaf.tailPendingAnsi ? normalized : null
      this.appendToLeaf(leaf, reusable ?? normalizeTerminalChunk(data, leaf.tailPendingAnsi), chunk)
    }
  }

  /** Bytes are missing: an escape sequence split before the gap must not join what comes after it,
   *  and the cursor may have moved. */
  noteGap(ptyId: string): void {
    const pty = this.deps.registry().ensurePtyRecord(ptyId)
    const seed = pty?.tailSeed
    if (seed) {
      seed.livePendingAnsi = PENDING_CURSOR_JUMP
    }
    // The saved text already shows what is missing.
    const covered = seed && this.deps.output.getPtyOutputSequence(ptyId) <= seed.through
    if (pty) {
      pty.tailPendingAnsi = covered ? pty.tailPendingAnsi : PENDING_CURSOR_JUMP
      // Before any output, too: a gap ahead of the reattach fence still rules out its vouch.
      pty.commandPaint ??= new TerminalCommandPaint()
      pty.commandPaint.noteGap()
    }
    for (const leaf of this.deps.records.getLeavesForPty(ptyId)) {
      if (!covered || leaf.tailPendingAnsi !== pty?.tailPendingAnsi) {
        leaf.tailPendingAnsi = PENDING_CURSOR_JUMP
      }
    }
  }

  private appendToPty(
    pty: RuntimePtyWorktreeRecord,
    { ptyId, data, at, seq, rawLength, transformed }: OutputChunk
  ): NormalizedChunk {
    this.deps.records.terminalIdentity.setPtyConnected(pty, true)
    pty.disconnectedAt = null
    pty.lastOutputAt = at
    const seed = pty.tailSeed
    const covered = (seed?.through ?? 0) - (seq - rawLength)
    const normalized = normalizeTerminalChunk(data, livePendingAnsi(pty, { seq, rawLength }))
    if (seed) {
      seed.livePendingAnsi = normalized.pendingAnsi
    }
    if (normalized.text) {
      pty.lastTextOutputAt = at
    }
    this.shellCommandMarks.notePaintMarks(
      ptyId,
      observeTerminalCommandPaint(pty, data, normalized.text, at)
    )
    // The snapshot may already show this live output. Only the line buffers skip it.
    let tail: NormalizedChunk | null = normalized
    if (covered > 0 && covered >= rawLength) {
      tail = null
    } else if (covered > 0 && (transformed || rawLength !== data.length)) {
      // No place to cut: repeated lines beat lost ones.
      pty.tailTruncated = true
    } else if (covered > 0) {
      tail = normalizeTerminalChunk(data.slice(covered), pty.tailPendingAnsi)
    }
    if (tail) {
      pty.tailPendingAnsi = tail.pendingAnsi
      appendToTail(pty, tail)
    }
    this.deps.input.waitBlockedChecks.schedule(ptyId, normalized.text, at)
    return normalized
  }

  private markPaneAlive(
    leaf: RuntimeLeafRecord,
    pty: RuntimePtyWorktreeRecord | null,
    { ptyId, at }: OutputChunk
  ): void {
    const { window, records, registry } = this.deps
    registry().recordPtyWorktree(ptyId, leaf.worktreeId, {
      connected: true,
      lastOutputAt: pty?.lastOutputAt ?? at,
      ...(pty ? {} : { preview: readTerminalTailPreview(leaf) }),
      tabId: leaf.tabId,
      paneKey: records.makeRuntimePaneKey(leaf),
      surfaceRecordedAtGraphSequence: records.graphSequence
    })
    records.terminalIdentity.updateLeafConnected(leaf, true)
    leaf.writable = window.graphStatus === 'ready'
    leaf.lastOutputAt = at
  }

  /** A leaf usually mirrors its PTY, so large output is split into lines only once. */
  private copyTailToLeaf(leaf: RuntimeLeafRecord, pty: RuntimePtyWorktreeRecord): void {
    leaf.tailBuffer = pty.tailBuffer
    leaf.tailTranscriptBuffer = pty.tailTranscriptBuffer
    leaf.tailTranscriptChars = pty.tailTranscriptChars
    leaf.tailPartialLine = pty.tailPartialLine
    leaf.tailPendingAnsi = pty.tailPendingAnsi
    leaf.tailRedrawCursor = pty.tailRedrawCursor
    leaf.tailTruncated = pty.tailTruncated
    leaf.tailLinesTotal = pty.tailLinesTotal
    leaf.tailPreview = pty.tailPreview
    leaf.waitBlockedAt = pty.waitBlockedAt
    // The PTY's wait scan is throttled: copying undefined makes the leaf work its own out next chunk.
    this.setLeafWaitState(leaf, pty.ptyId, pty.tailWaitState)
  }

  private appendToLeaf(
    leaf: RuntimeLeafRecord,
    normalized: NormalizedChunk,
    { ptyId, at }: OutputChunk
  ): void {
    leaf.tailPendingAnsi = normalized.pendingAnsi
    // Read before the rings change in place, so a chunk that erases to blank still compares with it.
    const priorPreview = readTerminalTailPreview(leaf)
    const previousWaitState =
      leaf.tailWaitState?.fromTail === true
        ? leaf.tailWaitState
        : computeTerminalTailWaitState(leaf.tailBuffer, leaf.tailPartialLine, priorPreview)
    appendToTail(leaf, normalized)
    const waitState = computeTerminalTailWaitState(
      leaf.tailBuffer,
      leaf.tailPartialLine,
      priorPreview
    )
    if (tailGainedNewerBlockedReason(previousWaitState, waitState, normalized.text)) {
      leaf.waitBlockedAt = at
    }
    this.setLeafWaitState(leaf, ptyId, waitState)
  }

  private setLeafWaitState(
    leaf: RuntimeLeafRecord,
    ptyId: string,
    waitState: RuntimeLeafRecord['tailWaitState']
  ): void {
    if (!('tailWaitState' in leaf)) {
      this.deps.records.terminalIdentity.handleTouches.touchInstallPty(ptyId)
    }
    leaf.tailWaitState = waitState
  }
}

function appendToTail(
  record: RuntimePtyWorktreeRecord | RuntimeLeafRecord,
  normalized: NormalizedChunk
): void {
  const tail = appendNormalizedToTailBuffer(
    record.tailBuffer,
    record.tailPartialLine,
    normalized.text,
    record.tailRedrawCursor,
    normalized.hasVerticalControl,
    record
  )
  const transcript = appendCompletedTerminalTranscript(
    record.tailTranscriptBuffer,
    record.tailTranscriptChars,
    tail.newlyCompletedLines,
    tail.newCompleteLines,
    record
  )
  record.tailBuffer = tail.lines
  record.tailTranscriptBuffer = transcript.lines
  record.tailTranscriptChars = transcript.characters
  record.tailPartialLine = tail.partialLine
  record.tailRedrawCursor = tail.redrawCursor
  record.tailTruncated = record.tailTruncated || tail.truncated || transcript.truncated
  record.tailLinesTotal += tail.newCompleteLines
  record.tailPreview = null
}
