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
import type { ShellCommandMarks } from './shell-command-marks'
import { appendNormalizedToTailBuffer } from './tail/terminal-tail-buffer'
import {
  appendCompletedTerminalTranscript,
  detachSharedTailRings,
  ensureOwnedTailRings,
  prepareLeafTailMirrorMatches,
  readTerminalTailPreview
} from './tail/terminal-tail-state'
import { hasRowsBelowCursor } from './tail/terminal-tail-rows-below'
import {
  normalizeTerminalChunk,
  PENDING_CURSOR_JUMP,
  withoutRowMoves
} from './terminal-ansi-normalization'

type OutputChunk = { ptyId: string; data: string; at: number; columns: number | undefined }
type NormalizedChunk = ReturnType<typeof normalizeTerminalChunk>

/** Appends each chunk to the last lines kept for a terminal, and to those of the panes showing it. */
export class TerminalChunkTails {
  constructor(
    private readonly deps: Pick<
      PtyOutputIngestionDeps,
      'window' | 'records' | 'ptyHost' | 'input' | 'registry'
    >,
    private readonly shellCommandMarks: ShellCommandMarks
  ) {}

  record(ptyId: string, data: string, at: number): void {
    const { records, ptyHost, registry } = this.deps
    const columns = ptyHost.getTerminalSize(ptyId)?.cols
    const chunk: OutputChunk = { ptyId, data, at, columns }
    const pty = registry().ensurePtyRecord(ptyId)
    const leaves = records.getLeavesForPty(ptyId)
    const pendingAnsiBefore = pty?.tailPendingAnsi ?? null
    const rowsBelowBefore = hasRowsBelowCursor(pty?.tailRedrawCursor)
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
      const rowsBelow = hasRowsBelowCursor(leaf.tailRedrawCursor)
      // The same carried state normalizes the same chunk identically.
      const isSame = pendingAnsiBefore === leaf.tailPendingAnsi && rowsBelowBefore === rowsBelow
      const leafNormalized =
        (isSame && normalized) || normalizeTerminalChunk(data, leaf.tailPendingAnsi, rowsBelow)
      this.appendToLeaf(leaf, leafNormalized, chunk)
    }
  }

  /** Bytes are missing: an escape sequence split before the gap must not join what comes after it,
   *  and the cursor may have moved. */
  noteGap(ptyId: string): void {
    const pty = this.deps.registry().ensurePtyRecord(ptyId)
    if (pty) {
      noteCursorLost(pty)
      // Before any output, too: a gap ahead of the reattach fence still rules out its vouch.
      pty.commandPaint ??= new TerminalCommandPaint()
      pty.commandPaint.noteGap()
    }
    for (const leaf of this.deps.records.getLeavesForPty(ptyId)) {
      noteCursorLost(leaf)
    }
  }

  private appendToPty(
    pty: RuntimePtyWorktreeRecord,
    { ptyId, data, at, columns }: OutputChunk
  ): NormalizedChunk {
    this.deps.records.terminalIdentity.setPtyConnected(pty, true)
    pty.disconnectedAt = null
    pty.lastOutputAt = at
    const rowsBelow = hasRowsBelowCursor(pty.tailRedrawCursor)
    const normalized = normalizeTerminalChunk(data, pty.tailPendingAnsi, rowsBelow)
    if (normalized.text) {
      pty.lastTextOutputAt = at
    }
    pty.tailPendingAnsi = normalized.pendingAnsi
    this.shellCommandMarks.notePaintMarks(
      ptyId,
      observeTerminalCommandPaint(pty, data, normalized.text, at)
    )
    appendToTail(pty, normalized, columns)
    this.deps.input.waitBlockedChecks.schedule(ptyId, withoutRowMoves(normalized.text), at)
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
    leaf.tailCutLineNumbers = pty.tailCutLineNumbers
    leaf.tailPreview = pty.tailPreview
    leaf.waitBlockedAt = pty.waitBlockedAt
    // The PTY's wait scan is throttled: copying undefined makes the leaf work its own out next chunk.
    this.setLeafWaitState(leaf, pty.ptyId, pty.tailWaitState)
  }

  private appendToLeaf(
    leaf: RuntimeLeafRecord,
    normalized: NormalizedChunk,
    { ptyId, at, columns }: OutputChunk
  ): void {
    leaf.tailPendingAnsi = normalized.pendingAnsi
    // Read before the rings change in place, so a chunk that erases to blank still compares with it.
    const priorPreview = readTerminalTailPreview(leaf)
    const previousWaitState =
      leaf.tailWaitState?.fromTail === true
        ? leaf.tailWaitState
        : computeTerminalTailWaitState(leaf.tailBuffer, leaf.tailPartialLine, priorPreview)
    appendToTail(leaf, normalized, columns)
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

function noteCursorLost(record: RuntimePtyWorktreeRecord | RuntimeLeafRecord): void {
  record.tailPendingAnsi = PENDING_CURSOR_JUMP
  if (record.tailRedrawCursor?.rowsBelow) {
    const { rowFromEnd, column } = record.tailRedrawCursor
    record.tailRedrawCursor = { rowFromEnd, column }
  }
}

function appendToTail(
  record: RuntimePtyWorktreeRecord | RuntimeLeafRecord,
  normalized: NormalizedChunk,
  columns: number | undefined
): void {
  const previousLinesTotal = record.tailLinesTotal
  const previousLineCut = record.tailCutLineNumbers.at(-1) === previousLinesTotal
  const tail = appendNormalizedToTailBuffer(
    record.tailBuffer,
    record.tailPartialLine,
    normalized.text,
    record.tailRedrawCursor,
    normalized.hasVerticalControl,
    previousLineCut,
    record,
    columns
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
  let cutLineNumbers = record.tailCutLineNumbers
  if (previousLineCut || tail.newlyCompletedCutLineOffsets.length > 0) {
    cutLineNumbers = cutLineNumbers.filter((lineNumber) => lineNumber !== previousLinesTotal)
  }
  if (tail.newlyCompletedCutLineOffsets.length > 0) {
    cutLineNumbers = cutLineNumbers.concat(
      tail.newlyCompletedCutLineOffsets.map((offset) => previousLinesTotal + offset)
    )
  }
  record.tailLinesTotal += tail.newCompleteLines
  if (tail.partialLineCut && cutLineNumbers.at(-1) !== record.tailLinesTotal) {
    cutLineNumbers = [...cutLineNumbers, record.tailLinesTotal]
  }
  const oldestCursor = Math.max(0, record.tailLinesTotal - record.tailTranscriptBuffer.length)
  if (cutLineNumbers.length > 0 && cutLineNumbers[0]! < oldestCursor) {
    cutLineNumbers = cutLineNumbers.filter((lineNumber) => lineNumber >= oldestCursor)
  }
  record.tailCutLineNumbers = cutLineNumbers
  record.tailPreview = null
}
