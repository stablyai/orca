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
    | 'repaintHiddenOutputOnceQuiet'
  >

export function bindAbandonHiddenOutputRestore(session: HiddenOutputRestoreAbandonSession): void {
  // Background abandonment would swallow loss disclosure; retain recovery and spent counters so reveal tries once, then heals or banners visibly.
  session.deferHiddenOutputRestoreLossToReveal = function (): boolean {
    if (shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
      return false
    }
    // Cancel the throttled old deadline before it can invalidate reveal’s fresh snapshot.
    session.hiddenRestore.cancelForegroundDeadline()
    session.hiddenRestore.oweAgain()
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
      session.hiddenRestore.ptyId !== expectedPtyId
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
    const hadPendingOverflow = session.hiddenRestoreQueue.takeOverflow()
    const pendingChunks = session.hiddenRestoreQueue.takeAll()
    const { replayingSnapshot } = session.hiddenRestore
    if (session.hiddenOutputSnapshotScrollRestore?.ptyId === expectedPtyId) {
      // Before the generation moves on, while the restore still counts as current.
      session.hiddenOutputSnapshotScrollRestore.stopImages()
    }
    session.hiddenRestore.abandon()
    session.hiddenRestoreBudget.resetDeferredRetries()
    if (
      session.hiddenOutputSnapshotScrollRestore?.valid &&
      session.hiddenOutputSnapshotScrollRestore.ptyId === expectedPtyId
    ) {
      // Why: flood abandonment stops recovery bookkeeping, but its already-queued replay must keep the rebuild bracket and final pin.
      session.hiddenOutputSnapshotScrollRestore.generation = session.hiddenRestore.generation
    }
    session.hiddenStartupRendererQueryPending = ''
    session.hiddenRendererStateDirty = false

    // Why quiet: flood cuts abandon deliberately and repaint post-flood, so the "restore unavailable" warning would be noise the repaint wipes.
    if (!opts.quiet && !rearmedRestore) {
      // Final loss disclosure cancels earlier backpressure repaint so it cannot reopen recovery and duplicate the banner.
      session.restoreFlood.cancelRepaint()
      if (session.hiddenRestore.endLoss()) {
        session.writeAbandonedRestoreGap()
      } else {
        session.writeRestoreUnavailableWarning()
      }
      // A slow answer is only thrown away while output waits for it, so a quiet terminal can still be repaired.
      if (!session.hiddenRestoreBudget.endLastAsk() && opts.snapshotPending) {
        session.repaintHiddenOutputOnceQuiet({ afterLastOutput: true })
      }
    }
    // The planned repaint stays: it wipes the line if a later request succeeds.
    else if (
      shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) &&
      session.hiddenRestore.takeOverdueLoss()
    ) {
      session.writeRestoreUnavailableWarning()
    }
    // Intact replay tails must reach queued live bytes without a parser or rendition reset.
    else if (!rearmedRestore && !opts.preserveReplayState) {
      session.writeAbandonedRestoreGap()
    }
    if (hadPendingOverflow) {
      return
    }
    const replayedSeq = replayingSnapshot?.seq ?? null
    const pendingWrites: { data: string; chunk: (typeof pendingChunks)[number] }[] = []
    for (const chunk of pendingChunks) {
      session.answerSnapshotCoveredQueries(chunk, chunk.coveredThroughSeq ?? replayedSeq)
      const sliced = session.getChunkDataAfterSnapshot(chunk, replayedSeq ?? undefined)
      pendingWrites.push({ data: sliced ?? chunk.data, chunk })
    }
    if (replayingSnapshot) {
      session.restoredSnapshot.set(
        expectedPtyId,
        replayingSnapshot,
        replayingSnapshot.paintsContent
      )
      for (const chunk of pendingChunks) {
        if (typeof chunk.seq === 'number') {
          session.restoredSnapshot.advanceTo(chunk.seq)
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
      session.rendererSequence.record(chunk)
    }
    if (pendingData) {
      session.writePtyOutputToXterm(pendingData, true)
    }
  }
}
