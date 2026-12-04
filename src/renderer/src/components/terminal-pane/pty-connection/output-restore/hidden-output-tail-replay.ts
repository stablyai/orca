/** Replays the bytes main dropped while a still-mounted pane was hidden when xterm can continue them exactly; any doubt leaves the reveal to the snapshot restore. */
import type { PtyHiddenOutputTail } from '../../../../../../shared/terminal/replay/pty-model-restore-marker'
import { queuedByTerminal } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
import { flushTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { recordTerminalOutput } from '@/lib/pane-manager/terminal-scroll/pane-scroll'
import { isPaneReplaying, waitForTerminalReplayWritesParsed } from '../../snapshots/replay-guard'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import { hasHiddenGraphicsOutputGap } from '../output/hidden-graphics-delivery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

const SYNCHRONIZED_OUTPUT_MODE = '\x1b[?2026'

function isWellFormedTail(tail: PtyHiddenOutputTail): boolean {
  return (
    typeof tail.data === 'string' &&
    Number.isSafeInteger(tail.startSeq) &&
    Number.isSafeInteger(tail.endSeq) &&
    tail.endSeq - tail.startSeq === tail.data.length
  )
}

function canContinueFromHiddenTail(
  session: ConnectPanePtySession,
  ptyId: string,
  tail: PtyHiddenOutputTail
): boolean {
  const terminal = session.pane.terminal
  if (
    !isWellFormedTail(tail) ||
    !session.isHiddenDeliveryGateManagedPty(ptyId) ||
    !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) ||
    // A restore owed or under way replaces the very buffer the tail would extend.
    session.hiddenOutputRestoreNeeded ||
    session.hiddenOutputRestoreInFlight !== null ||
    session.hiddenOutputRestoreScheduled ||
    session.hiddenOutputRestoreRetryDeferred ||
    session.hiddenOutputRestorePendingChunks.length > 0 ||
    session.hiddenOutputRestorePendingOverflow ||
    session.isForegroundRestoreBackpressureContext() ||
    session.hiddenRendererStateDirty ||
    session.hiddenStartupRendererQueryPending ||
    hasHiddenGraphicsOutputGap(session.transport, ptyId) ||
    session.deferredReattachLiveData !== null ||
    session.pendingReplayData !== null ||
    isPaneReplaying(session.deps.replayingPanesRef, session.pane.id) ||
    isTerminalWritePipelineCertifiedDead(terminal) ||
    terminal.cols !== tail.cols ||
    terminal.rows !== tail.rows ||
    !session.streamPosition.continuesExactlyAt(ptyId, tail.startSeq)
  ) {
    return false
  }
  // The native Windows frame scanner follows DEC 2026 through live writes only.
  if (
    session.shouldProtectNativeWindowsSynchronizedOutput &&
    (session.synchronizedForegroundOutputActive || tail.data.includes(SYNCHRONIZED_OUTPUT_MODE))
  ) {
    return false
  }
  // Bytes admitted before the hide must parse first; a held frame cannot be flushed ahead of the tail.
  flushTerminalOutput(terminal)
  return !queuedByTerminal.has(terminal)
}

/** True when the tail was written and the episode needs no snapshot; its ACK follows the parse. */
export function replayHiddenOutputTail(
  session: ConnectPanePtySession,
  ptyId: string,
  hiddenDropEpisode: number,
  tail: PtyHiddenOutputTail
): boolean {
  if (!canContinueFromHiddenTail(session, ptyId, tail)) {
    return false
  }
  const terminal = session.pane.terminal
  // The transport never saw these bytes, so its cross-chunk carry cannot span them.
  session.transport.resetCrossChunkParserState?.()
  if (tail.data) {
    session.kittyKeyboardModes.scan(tail.data)
    // Why the replay guard: main already answered the tail's queries at ingestion.
    session.writeReplayData(tail.data)
    recordTerminalOutput(terminal)
    session.streamPosition.anchor(ptyId, tail.endSeq)
    session.recordRendererOrderedSeq({ seq: tail.endSeq })
    // Advance the continuity point so the next live chunk is not misread as following a gap.
    if (
      session.restoredSnapshotBaselinePtyId === ptyId &&
      session.restoredSnapshotExpectedStartSeq !== null
    ) {
      session.restoredSnapshotExpectedStartSeq = Math.max(
        session.restoredSnapshotExpectedStartSeq,
        tail.endSeq
      )
    }
  }
  const streamGeneration = session.transportStreamGeneration
  // Ack only after paint, like the snapshot restore: an unpainted tail must leave main's drop memory.
  void waitForTerminalReplayWritesParsed(terminal).then(() => {
    if (
      session.disposed ||
      session.transport.getPtyId() !== ptyId ||
      session.transportStreamGeneration !== streamGeneration ||
      isTerminalWritePipelineCertifiedDead(terminal)
    ) {
      return
    }
    session.ackHiddenOutputRestoreApplied(ptyId, hiddenDropEpisode)
  })
  return true
}
