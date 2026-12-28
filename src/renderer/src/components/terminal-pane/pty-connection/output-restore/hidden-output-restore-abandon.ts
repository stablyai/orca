import { cancelScheduledHiddenOutputRestore } from './hidden-output-restore-scheduler'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type {
  HiddenOutputRestore,
  PaneSessionBase,
  PaneStreamAdmission
} from '../pane-session-field-groups'

export type HiddenOutputRestoreAbandon = {
  deferHiddenOutputRestoreLossToReveal: () => boolean
  abandonHiddenOutputRestoreAndDrainPendingForeground: (
    expectedPtyId: string,
    opts?: {
      quiet?: boolean
      rearm?: boolean
      snapshotPending?: boolean
      preserveReplayState?: boolean
    }
  ) => void
}

type HiddenOutputRestoreAbandonSession = PaneSessionBase &
  HiddenOutputRestore &
  PaneStreamAdmission &
  Pick<
    ConnectPanePtySession,
    | 'canUseHiddenOutputSnapshot'
    | 'hiddenStartupRendererQueryPending'
    | 'hiddenRendererStateDirty'
    | 'setRestoredSnapshotBaseline'
  >

export function bindAbandonHiddenOutputRestore(session: HiddenOutputRestoreAbandonSession): void {
  // Background abandonment would swallow loss disclosure; retain recovery and spent counters so reveal tries once, then heals or banners visibly.
  session.deferHiddenOutputRestoreLossToReveal = function (): boolean {
    if (shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
      return false
    }
    // Cancel the throttled old deadline before it can invalidate reveal’s fresh snapshot.
    session.clearHiddenOutputRestoreForegroundDeadlineTimer()
    session.hiddenOutputRestoreNeeded = true
    return true
  }

  session.abandonHiddenOutputRestoreAndDrainPendingForeground = function (
    expectedPtyId: string,
    opts: {
      quiet?: boolean
      rearm?: boolean
      snapshotPending?: boolean
      preserveReplayState?: boolean
    } = {}
  ): void {
    if (
      session.transport.getPtyId() !== expectedPtyId ||
      session.hiddenOutputRestorePtyId !== expectedPtyId
    ) {
      session.resetHiddenOutputRestoreIfPtyChanged()
      return
    }
    const rearmedRestore =
      opts.rearm !== false &&
      !opts.quiet &&
      session.canUseHiddenOutputSnapshot(expectedPtyId) &&
      session.rearmHiddenOutputRestoreInsteadOfWarning(expectedPtyId, 'abandon-deadline', {
        snapshotPending: opts.snapshotPending === true
      })
    const pendingChunks = session.hiddenOutputRestorePendingOverflow
      ? []
      : session.hiddenOutputRestorePendingChunks.slice()
    const hadPendingOverflow = session.hiddenOutputRestorePendingOverflow
    const replayingSnapshot = session.hiddenOutputRestoreReplayingSnapshot
    session.hiddenOutputRestoreReplayingSnapshot = null
    session.hiddenOutputRestoreUnhideSeq = null
    session.hiddenOutputRestoreGeneration += 1
    if (
      session.hiddenOutputSnapshotScrollRestore?.valid &&
      session.hiddenOutputSnapshotScrollRestore.ptyId === expectedPtyId
    ) {
      // Why: flood abandonment stops recovery bookkeeping, but its already-queued replay must keep the rebuild bracket and final pin.
      session.hiddenOutputSnapshotScrollRestore.generation = session.hiddenOutputRestoreGeneration
    }
    session.hiddenOutputRestoreInFlight = null
    session.hiddenOutputRestoreNeeded = false
    session.hiddenOutputRestorePtyId = null
    session.hiddenOutputRestorePendingChunks = []
    session.hiddenOutputRestorePendingChars = 0
    session.hiddenOutputRestorePendingOverflow = false
    session.hiddenOutputRestoreFreshSnapshotNeeded = false
    session.hiddenOutputRestoreRetryDeferred = false
    session.hiddenOutputRestoreScheduled = false
    session.hiddenStartupRendererQueryPending = ''
    session.hiddenRendererStateDirty = false
    cancelScheduledHiddenOutputRestore(session.pane.terminal)
    session.clearHiddenOutputRestoreDeferredRetryTimer()
    session.clearHiddenOutputRestoreForegroundDeadlineTimer()
    session.hiddenOutputRestoreDeferredRetryAttempts = 0

    // Why quiet: flood cuts abandon deliberately and repaint post-flood, so the "restore unavailable" warning would be noise the repaint wipes.
    if (!opts.quiet && !rearmedRestore) {
      // Final loss disclosure cancels earlier backpressure repaint so it cannot reopen recovery and duplicate the banner.
      session.clearHiddenOutputRestoreFloodRepaintTimer()
      session.writeRestoreUnavailableWarning()
    }
    // Intact replay tails must reach queued live bytes without a parser or rendition reset.
    else if (!rearmedRestore && !opts.preserveReplayState) {
      session.writeAbandonedRestoreGap()
    }
    if (hadPendingOverflow) {
      return
    }
    const replayedSeq = typeof replayingSnapshot?.seq === 'number' ? replayingSnapshot.seq : null
    const pendingWrites: { data: string; chunk: (typeof pendingChunks)[number] }[] = []
    for (const chunk of pendingChunks) {
      session.answerSnapshotCoveredQueries(chunk, replayedSeq)
      const sliced =
        replayedSeq === null ? chunk.data : session.getChunkDataAfterSnapshot(chunk, replayedSeq)
      pendingWrites.push({ data: sliced ?? chunk.data, chunk })
    }
    if (replayingSnapshot && replayedSeq !== null) {
      session.setRestoredSnapshotBaseline(
        expectedPtyId,
        replayingSnapshot,
        replayingSnapshot.paintsContent === true
      )
      for (const chunk of pendingChunks) {
        if (typeof chunk.seq === 'number' && session.restoredSnapshotExpectedStartSeq !== null) {
          session.restoredSnapshotExpectedStartSeq = Math.max(
            session.restoredSnapshotExpectedStartSeq,
            chunk.seq
          )
        }
      }
    }
    // One coalesced write; each admission advances the stream position past the chunk before it.
    let pendingData = ''
    for (const { data, chunk } of pendingWrites) {
      if (data) {
        // A reset above moved xterm off the stream; resume only where xterm is or at a proven boundary (#33766).
        // The abandon already disclosed the loss or deferred to the post-flood repaint.
        const admitted = session.admitStreamBytes(data, chunk, { repairsOwnSkips: true })
        if (admitted !== null) {
          pendingData += admitted
        }
      }
      session.recordRendererOrderedSeq(chunk)
    }
    if (pendingData) {
      session.writePtyOutputToXterm(pendingData, true)
    }
  }
}
