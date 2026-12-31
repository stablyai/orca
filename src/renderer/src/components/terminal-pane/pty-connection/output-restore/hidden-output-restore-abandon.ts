import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'

import { answerQueriesOf, withoutAnsweredQueries } from './answered-queries'
import { passStatusPart, settleShownPart } from './hidden-output-restore-drain'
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
      ended?: boolean
    }
  ) => void
  writeHeldOutputOfEndedPty: (ptyId: string) => void
}

type HiddenOutputRestoreAbandonSession = PaneSessionBase &
  HiddenOutputRestore &
  PaneStreamAdmission &
  Pick<
    ConnectPanePtySession,
    | 'canUseHiddenOutputSnapshot'
    | 'reattachDeferral'
    | 'transportStreamGeneration'
    | 'hiddenStartupRendererQueryPending'
    | 'hiddenRendererStateDirty'
    | 'repaintHiddenOutputOnceQuiet'
    | 'respondToDiscardedPixelSizeQueries'
    | 'sendDesktopQueryReplyImmediate'
    | 'terminalCapabilityRepliesDisposable'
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
      ended?: boolean
    } = {}
  ): void {
    if (
      (session.transport.getPtyId() !== expectedPtyId && opts.ended !== true) ||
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
    const { replayingSnapshot } = session.hiddenRestore
    session.hiddenRestoreQueue.forgetLostOutput()
    const pendingChunks = session.hiddenRestoreQueue.takeAll()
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
      // The host may only have been too busy or too slow, so a quiet terminal can still be repaired.
      if (!session.hiddenRestoreBudget.endLastAsk()) {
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
    else if (!rearmedRestore && !opts.preserveReplayState && !session.reattachDeferral.active) {
      session.writeAbandonedRestoreGap()
    }
    if (session.reattachDeferral.active) {
      // An image the host pushed is still painting and may show some of this, so it waits its turn.
      session.reattachDeferral.deferFirst(
        pendingChunks.map(({ data, imagesBefore, ...meta }) => ({
          data,
          meta,
          ptyId: expectedPtyId,
          imagesBefore: imagesBefore ?? 0,
          streamGeneration: session.transportStreamGeneration,
          observed: true
        }))
      )
      return
    }
    const replayedSeq = replayingSnapshot?.seq ?? null
    const pendingWrites: { data: string; chunk: (typeof pendingChunks)[number] }[] = []
    for (const chunk of pendingChunks) {
      settleShownPart(session, chunk, replayedSeq ?? undefined)
      // Without a place to cut at, doubled lines beat lost ones.
      const uncovered = session.getChunkAfterSnapshot(chunk, replayedSeq ?? undefined)
      if (uncovered) {
        pendingWrites.push({ data: uncovered.data, chunk: uncovered.delivered })
      } else {
        // The part that the image shows had its answers.
        answerQueriesOf(session, chunk, 'sizes-and-attributes')
        const data = withoutAnsweredQueries(chunk.data, 'sizes-and-attributes')
        pendingWrites.push({ data, chunk })
      }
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
      } else if (!chunk.data) {
        pendingData += passStatusPart(session, chunk)
      }
      session.rendererSequence.record(chunk)
    }
    if (pendingData) {
      session.writePtyOutputToXterm(pendingData, true)
    }
  }

  // No host will answer for an ended PTY, so its last output shows only if it is written now.
  session.writeHeldOutputOfEndedPty = function (ptyId: string): void {
    const { hiddenRestoreQueue, hiddenRestore } = session
    if (hiddenRestore.ptyId !== ptyId || !hiddenRestoreQueue.blocksOutput) {
      return
    }
    const { replayingSnapshot } = hiddenRestore
    const next = hiddenRestoreQueue.chunks.find(
      ({ seq, coveredThroughSeq = 0 }) => seq !== undefined && seq > coveredThroughSeq
    )
    session.abandonHiddenOutputRestoreAndDrainPendingForeground(ptyId, {
      quiet: true,
      ended: true,
      preserveReplayState: replayingSnapshot
        ? !hiddenRestoreQueue.lostOutputAfter(replayingSnapshot.seq)
        : next?.seq !== undefined &&
          session.restoredSnapshot.pushedImageReaches(
            next.seq - (next.rawLength ?? next.data.length)
          )
    })
  }
}
