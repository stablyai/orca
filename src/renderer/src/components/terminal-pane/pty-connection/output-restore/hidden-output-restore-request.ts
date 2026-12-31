import * as unhideCoverage from './hidden-unhide-snapshot-coverage'
import {
  mustRestoreAgainForInlineImages,
  requestInlineImageRedraw
} from './hidden-inline-image-redraw'
import { useAppStore } from '@/store/index'
import { isTerminalWritePipelineCertifiedDead } from '@/lib/pane-manager/terminal-output/terminal-write-pipeline-health'
import { requestTerminalPaneRecovery } from '../../render-health/recovery/terminal-pane-recovery'
import { registerStaleDocumentVisibilityRecovery } from '@/lib/window-activity/stale-document-visibility'
import { warnTerminalLifecycleAnomaly } from '@/lib/terminal/layout/terminal-lifecycle-diagnostics'
import { registerTerminalBacklogRecovery } from '@/lib/pane-manager/terminal-output/pane-terminal-output-queue-registry'
import { resolveHiddenRestoreScrollbackRows } from '../../snapshots/terminal-hidden-restore-scrollback'

import { HIDDEN_OUTPUT_RESTORE_MAX_LOOP_ITERATIONS } from './hidden-output-restore-limits'
import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'
import {
  restoredSnapshotPaintsPrintableContent,
  snapshotCarriesNoImage
} from '../../snapshots/restored-snapshot-coverage'

import type { HiddenOutputRestoreRequestSession } from './hidden-output-restore-request-session'
import {
  classifyHiddenOutputSnapshotReject,
  type HiddenOutputSnapshotResult
} from './hidden-output-snapshot-serialize'

/** Only an image can show what the full queue dropped. The next live chunk asks again, or the timer if none comes. */
function askBusyHostAgain(session: HiddenOutputRestoreRequestSession): boolean {
  if (
    !session.hiddenRestoreQueue.lostOutputAfter(undefined) ||
    !session.hiddenRestoreBudget.mayWaitForBusyHost()
  ) {
    return false
  }
  session.hiddenRestore.oweAfterMissedSnapshot()
  session.hiddenRestore.deferRetry()
  session.hiddenRestore.scheduleRetry(() => {
    if (!session.disposed && session.hiddenRestore.needed) {
      session.requestHiddenOutputRestoreIfNeeded()
    }
  })
  return true
}

/** Records where the output that the pane now shows ends. An answer without an image shows none, whatever its seq. */
function noteShownOutput(
  session: HiddenOutputRestoreRequestSession,
  ptyId: string,
  snapshot: Extract<HiddenOutputSnapshotResult, { kind: 'snapshot' }>['snapshot'],
  newerImageSeq: number | undefined
): { shownSeq: number | undefined; showsNothing: boolean } {
  if (newerImageSeq !== undefined) {
    session.restoredSnapshot.set(ptyId, { seq: newerImageSeq }, true)
    return { shownSeq: newerImageSeq, showsNothing: false }
  }
  if (snapshotCarriesNoImage(snapshot)) {
    session.restoredSnapshot.retireBaseline()
    return { shownSeq: undefined, showsNothing: true }
  }
  // Why: everything at/before snapshot.seq is now painted; chunks still draining from main's ACK backlog below it are duplicates to suppress.
  session.restoredSnapshot.set(ptyId, snapshot, restoredSnapshotPaintsPrintableContent(snapshot))
  return { shownSeq: snapshot.seq, showsNothing: false }
}

export function bindHiddenOutputRestoreRequest(session: HiddenOutputRestoreRequestSession): void {
  session.requestHiddenOutputRestoreIfNeeded = function (opts?: {
    bypassScheduler?: boolean
  }): boolean {
    // Why: once the write pipeline is probe-certified dead a restore can never parse; recovery owns the pane and the remount gets a fresh xterm + restore.
    if (isTerminalWritePipelineCertifiedDead(session.pane.terminal)) {
      // Why the re-kick: certification's recovery request can be budget-declined or cancelled by a sibling remount; without this, a revealed dead pane keeps the stale frame forever.
      if (!session.certifiedDeadRestoreRecoveryRequested && !session.disposed) {
        session.certifiedDeadRestoreRecoveryRequested = true
        const storePtyId = useAppStore.getState().ptyIdsByTabId?.[session.deps.tabId]?.[0] ?? null
        void requestTerminalPaneRecovery({
          tabId: session.deps.tabId,
          ptyId: session.transport.getPtyId() ?? storePtyId,
          reason: 'restore-blocked',
          terminalRecoveryGeneration: session.terminalRecoveryGeneration,
          terminalRecoveryInstanceId: session.terminalRecoveryInstance.id
        })
      }
      return false
    }
    session.resetHiddenOutputRestoreIfPtyChanged()
    const ptyId = session.hiddenRestore.ptyId ?? session.transport.getPtyId()
    if (!session.hiddenRestore.needed && session.hiddenRestoreQueue.chunks.length === 0) {
      return false
    }
    if (!session.canUseHiddenOutputSnapshot(ptyId)) {
      return false
    }
    session.hiddenRestore.claim(ptyId)
    if (session.hiddenRestore.inFlight) {
      session.armHiddenOutputRestoreForegroundDeadline()
      return true
    }
    if (session.hiddenRestore.isAbandonedRunning(ptyId)) {
      // One at a time, since each can hold many megabytes; the repaint once quiet asks again. A hidden pane asks at reveal.
      if (shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
        session.noteHiddenOutputRestoreFloodBackpressure()
        session.abandonHiddenOutputRestoreAndDrainPendingForeground(ptyId, {
          quiet: true,
          preserveReplayState: !session.hiddenRestoreQueue.lostOutputAfter(undefined)
        })
      }
      return true
    }
    if (!opts?.bypassScheduler) {
      if (!session.isActiveSplitPane?.()) {
        const scheduledGeneration = session.hiddenRestore.generation
        // Why: resume can reveal many split panes at once; spread inactive replays across frames so xterm scrollback replay doesn't block return.
        session.hiddenRestore.waitForTurn(() => {
          if (
            session.disposed ||
            session.hiddenRestore.generation !== scheduledGeneration ||
            session.hiddenRestore.ptyId !== ptyId ||
            session.transport.getPtyId() !== ptyId ||
            !session.canUseHiddenOutputSnapshot(ptyId) ||
            (!session.hiddenRestore.needed && session.hiddenRestoreQueue.chunks.length === 0) ||
            !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
          ) {
            // Return false when nothing replayed so the scheduler can use this frame for another pane.
            return false
          }
          return session.requestHiddenOutputRestoreIfNeeded({ bypassScheduler: true }) === true
        })
        return true
      }
      session.hiddenRestore.cancelTurn()
    }
    session.hiddenRestore.cancelRetry()
    session.hiddenRestore.allowRetry()

    const hiddenOutputRestoreTask = (async () => {
      // Backstop (rc.7.perf loop): bound how many snapshot fetch+replay rounds one task burns before yielding to the live stream.
      let restoreIterations = 0
      while (!session.disposed) {
        const currentPtyId = session.hiddenRestore.ptyId
        if (currentPtyId === null) {
          session.clearHiddenOutputRestoreState()
          return
        }
        if (!session.canUseHiddenOutputSnapshot(currentPtyId)) {
          if (session.hiddenRestore.ptyId === currentPtyId) {
            session.clearHiddenOutputRestoreState()
          }
          // Mid-restore remote PTY swaps change streams; they do not prove hidden-byte loss.
          if (
            !session.rearmHiddenOutputRestoreInsteadOfWarning(currentPtyId, 'restore-pty-swapped')
          ) {
            session.writeRestoreUnavailableWarning()
          }
          return
        }
        if (session.transport.getPtyId() !== currentPtyId) {
          if (session.hiddenRestore.ptyId === currentPtyId) {
            session.clearHiddenOutputRestoreState()
          }
          return
        }
        const restoreGeneration = session.hiddenRestore.generation
        // Captured before the fetch: the snapshot can only cover drops main reported by now.
        const coveredDropEpisode: number | null = session.hiddenDropEpisodes.latest
        const lossesBefore = session.hiddenRestoreQueue.lossCount
        session.restoredSnapshot.noteAsked(currentPtyId)
        session.hiddenRestore.beginSnapshot()
        let snapshotResult: HiddenOutputSnapshotResult
        try {
          snapshotResult = await session.serializeHiddenOutputSnapshot(currentPtyId, {
            scrollbackRows: resolveHiddenRestoreScrollbackRows(
              session.pane.terminal.options.scrollback
            )
          })
        } catch {
          snapshotResult = classifyHiddenOutputSnapshotReject(session, currentPtyId)
        }
        if (session.disposed) {
          return
        }
        const restoreGenerationChanged = session.hiddenRestore.generation !== restoreGeneration
        const restorePtyChanged =
          session.transport.getPtyId() !== currentPtyId ||
          session.hiddenRestore.ptyId !== currentPtyId
        if (restoreGenerationChanged || restorePtyChanged) {
          // Why: the snapshot belongs to the requested PTY; after reattach it's stale, and a stale generation may be an abandoned timeout superseded by a newer restore.
          if (restorePtyChanged && session.hiddenRestore.ptyId === currentPtyId) {
            session.clearHiddenOutputRestoreState()
          }
          return
        }
        if (snapshotResult.kind === 'retry-worthy') {
          if (snapshotResult.busy && askBusyHostAgain(session)) {
            return
          }
          if (session.hiddenRestoreBudget.chargeRefusal(snapshotResult.source)) {
            if (!session.deferHiddenOutputRestoreLossToReveal()) {
              session.abandonHiddenOutputRestoreAndDrainPendingForeground(currentPtyId, {
                rearm: false
              })
            }
            return
          }
          session.hiddenRestore.oweAfterMissedSnapshot()
          session.noteHiddenOutputRestoreFloodBackpressure()
          session.abandonHiddenOutputRestoreAndDrainPendingForeground(currentPtyId, { quiet: true })
          return
        }
        if (snapshotResult.kind === 'permanently-unavailable') {
          if (!session.deferHiddenOutputRestoreLossToReveal()) {
            session.abandonHiddenOutputRestoreAndDrainPendingForeground(currentPtyId, {
              rearm: false
            })
          }
          return
        }
        if (snapshotResult.kind === 'unknown-legacy-host') {
          session.hiddenRestore.markLegacyHost(currentPtyId)
          session.armHiddenOutputRestoreForegroundDeadline()
        }
        if (snapshotResult.kind !== 'snapshot') {
          session.hiddenRestore.oweAfterMissedSnapshot()
          session.hiddenRestore.deferRetry()
          session.scheduleHiddenOutputRestoreDeferredRetry()
          return
        }
        session.hiddenRestore.noteSnapshotAnswered()
        const snapshot = snapshotResult.snapshot
        session.hiddenRestoreBudget.reset()
        const newerImageSeq = await session.applyMainBufferSnapshot(snapshot)
        const paintedSeq = newerImageSeq ?? snapshot.seq
        if (
          session.disposed ||
          isTerminalWritePipelineCertifiedDead(session.pane.terminal) ||
          session.hiddenRestore.generation !== restoreGeneration ||
          session.hiddenRestore.ptyId !== currentPtyId ||
          session.transport.getPtyId() !== currentPtyId
        ) {
          return
        }
        const { shownSeq, showsNothing } = noteShownOutput(
          session,
          currentPtyId,
          snapshot,
          newerImageSeq
        )
        session.ackHiddenOutputRestoreApplied(currentPtyId, coveredDropEpisode)
        const needsFreshSnapshot =
          session.hiddenRestore.finishReplay(paintedSeq) || mustRestoreAgainForInlineImages(session)
        const drainOutcome = session.drainPendingLiveChunksAfterSnapshot(shownSeq)
        if (drainOutcome === 'drained' && !needsFreshSnapshot) {
          session.hiddenRestore.complete()
          session.restoreFlood.outranRestore = false
          requestInlineImageRedraw(session)
          return
        }
        if (!shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
          // Why: hidden bytes arriving during the snapshot aren't in renderer memory; leave recovery pending for reveal, don't loop snapshots in a throttled tab.
          session.hiddenRestore.oweAgain()
          return
        }
        const isOutrun =
          session.hiddenRestoreQueue.lossCount > lossesBefore &&
          session.hiddenRestoreQueue.lostOutputAfter(shownSeq) &&
          !showsNothing
        if (isOutrun && session.restoreFlood.outranRestore) {
          // A long flood outruns every image, so live output goes on and the repaint after it closes the gap.
          session.noteHiddenOutputRestoreFloodBackpressure()
          session.abandonHiddenOutputRestoreAndDrainPendingForeground(currentPtyId, { quiet: true })
          return
        }
        session.restoreFlood.outranRestore ||= isOutrun
        restoreIterations += 1
        if (restoreIterations >= HIDDEN_OUTPUT_RESTORE_MAX_LOOP_ITERATIONS) {
          // Backstop: re-looping this many times means the stream is winning the race.
          warnTerminalLifecycleAnomaly('hidden output restore hit its iteration cap', {
            tabId: session.deps.tabId,
            worktreeId: session.deps.worktreeId,
            leafId: session.pane.leafId,
            paneId: session.pane.id,
            ptyId: currentPtyId,
            reason: drainOutcome
          })
          session.noteHiddenOutputRestoreFloodBackpressure()
          session.abandonHiddenOutputRestoreAndDrainPendingForeground(currentPtyId, { quiet: true })
          return
        }
        session.hiddenRestore.oweAgain()
      }
    })()
    const trackedHiddenOutputRestore: Promise<void> = hiddenOutputRestoreTask.finally(() => {
      unhideCoverage.repairUnhandledMarker(session, trackedHiddenOutputRestore, ptyId)
      session.hiddenRestore.settle(trackedHiddenOutputRestore)
      // Never re-arm disposed tasks from finally; their immediate exit would create a heap-exhausting promise loop.
      if (session.disposed) {
        return
      }
      if (session.hiddenRestoreQueue.blocksOutput) {
        session.hiddenRestore.oweAgain()
        session.armHiddenOutputRestoreForegroundDeadline()
      }
      if (
        !session.hiddenRestore.retryDeferred &&
        session.hiddenRestore.needed &&
        shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
      ) {
        session.requestHiddenOutputRestoreIfNeeded()
      }
    })
    session.hiddenRestore.track(trackedHiddenOutputRestore)
    return true
  }

  session.unregisterBacklogRecovery = registerTerminalBacklogRecovery(session.pane.terminal, () => {
    // Why: clear the hidden-delivery bit BEFORE the restore snapshot request; bytes arriving in between are reconciled by the seq guard.
    session.syncHiddenRendererPtyDelivery()
    return session.requestHiddenOutputRestoreIfNeeded()
  })
  if (
    typeof document !== 'undefined' &&
    typeof document.addEventListener === 'function' &&
    typeof document.removeEventListener === 'function'
  ) {
    const onDocumentVisibilityChange = (): void => {
      // Why: document hide/show flips the foreground predicate with no pane lifecycle event; re-sync the hidden-delivery gate both ways.
      session.syncHiddenRendererPtyDelivery()
      if (shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)) {
        session.requestHiddenOutputRestoreIfNeeded()
      }
    }
    document.addEventListener('visibilitychange', onDocumentVisibilityChange)
    // Why: on stale macOS occlusion (visibilityState wedged 'hidden'), user input forces a resync — no visibilitychange fires, else the gate drops bytes forever.
    const unregisterStaleVisibilityRecovery = registerStaleDocumentVisibilityRecovery(
      onDocumentVisibilityChange
    )
    session.unregisterDocumentVisibilityRecovery = () => {
      document.removeEventListener('visibilitychange', onDocumentVisibilityChange)
      unregisterStaleVisibilityRecovery()
    }
  }
}
