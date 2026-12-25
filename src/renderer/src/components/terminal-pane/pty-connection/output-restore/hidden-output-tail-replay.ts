/** Replays the bytes main dropped while a still-mounted pane was hidden when xterm can continue them exactly; any doubt leaves the reveal to the snapshot restore. */
import type { PtyHiddenOutputTail } from '../../../../../../shared/terminal/replay/pty-model-restore-marker'
import { queuedByTerminal } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { isXtermInstanceDisposed } from '@/lib/pane-manager/terminal-output/xterm-instance-disposed'
import { presentPaneViewport } from '@/lib/pane-manager/terminal-rendering/pane-viewport-present'
import { recordTerminalOutput } from '@/lib/pane-manager/terminal-scroll/pane-scroll'
import { observeTerminalBracketedPasteModeOutput } from '../../input/paste/terminal-bracketed-paste'
import { isPaneReplaying, waitForTerminalReplayWritesParsed } from '../../snapshots/replay-guard'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import { hasHiddenGraphicsOutputGap } from '../output/hidden-graphics-delivery'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type {
  PaneSessionBase,
  PaneSnapshotReplay,
  HiddenRestoreProgress,
  RestoredSnapshotBaseline
} from '../pane-session-field-groups'

const SYNCHRONIZED_OUTPUT_MODE = '\x1b[?2026'

function isWellFormedTail(tail: PtyHiddenOutputTail): boolean {
  return (
    typeof tail.data === 'string' &&
    Number.isSafeInteger(tail.startSeq) &&
    Number.isSafeInteger(tail.endSeq) &&
    tail.endSeq - tail.startSeq === tail.data.length
  )
}

export type HiddenOutputTailReplaySession = PaneSessionBase &
  PaneSnapshotReplay &
  HiddenRestoreProgress &
  RestoredSnapshotBaseline &
  Pick<
    ConnectPanePtySession,
    | 'hasReceivedPtyOutput'
    | 'transportStreamGeneration'
    | 'ackHiddenOutputRestoreApplied'
    | 'isHiddenDeliveryGateManagedPty'
    | 'hiddenOutputRestoreScheduled'
    | 'hiddenOutputRestoreRetryDeferred'
    | 'hiddenOutputRestorePendingChunks'
    | 'hiddenOutputRestorePendingOverflow'
    | 'isForegroundRestoreBackpressureContext'
    | 'hiddenRendererStateDirty'
    | 'hiddenStartupRendererQueryPending'
    | 'deferredReattachLiveData'
    | 'pendingReplayData'
    | 'shouldProtectNativeWindowsSynchronizedOutput'
    | 'synchronizedForegroundOutputActive'
  >

function canContinueFromHiddenTail(
  session: HiddenOutputTailReplaySession,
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
    isXtermInstanceDisposed(terminal) ||
    // Unflushed pre-hide bytes are not yet parsed; engaging the replay guard ahead of them could mask live replies or span a flush failure.
    queuedByTerminal.has(terminal) ||
    terminal.cols !== tail.cols ||
    terminal.rows !== tail.rows ||
    !session.streamPosition.followsWithoutGap(ptyId, tail.startSeq)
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
  return true
}

/** True when the tail was written and the episode needs no snapshot; its ACK follows the parse. */
export function replayHiddenOutputTail(
  session: HiddenOutputTailReplaySession,
  ptyId: string,
  hiddenDropEpisode: number,
  tail: PtyHiddenOutputTail
): boolean {
  if (!canContinueFromHiddenTail(session, ptyId, tail)) {
    return false
  }
  // The withheld live deliveries, admitted as they would have been: a stream's first bytes ground xterm first.
  const data =
    tail.data &&
    session.streamPosition.admit(ptyId, tail.data, {
      startSeq: tail.startSeq,
      endSeq: tail.endSeq,
      startsAtGround: true,
      boundaryUnknown: false
    })
  if (data === null) {
    return false
  }
  const terminal = session.pane.terminal
  // The transport never saw these bytes, so its cross-chunk carry cannot span them.
  session.transport.resetCrossChunkParserState?.()
  if (data) {
    session.hasReceivedPtyOutput = true
    session.kittyKeyboardModes.scan(tail.data)
    observeTerminalBracketedPasteModeOutput(terminal, tail.data)
    // Why the replay guard: main already answered the tail's queries at ingestion. xterm holds the write's parse
    // callback until async APC handlers settle, so Kitty image replies are suppressed too.
    session.writeReplayData(data)
    recordTerminalOutput(terminal)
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
      isTerminalWritePipelineCertifiedDead(terminal) ||
      isXtermInstanceDisposed(terminal)
    ) {
      return
    }
    if (session.deps.isVisibleRef.current && session.pane.container) {
      presentPaneViewport(session.pane)
    }
    session.ackHiddenOutputRestoreApplied(ptyId, hiddenDropEpisode)
  })
  return true
}
