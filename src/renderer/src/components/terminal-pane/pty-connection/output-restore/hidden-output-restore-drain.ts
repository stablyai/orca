import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { recordTerminalFreezeBreadcrumb } from '@/lib/pane-manager/render-health/terminal-freeze-breadcrumbs'
import { redactPtyIdForDiagnostics } from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { isRemoteExecutionHostPtyId } from '#shared/execution-host/remote-execution-host-pty-id'

import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import { requestInlineImageRedraw } from './hidden-inline-image-redraw'
import type {
  HiddenOutputRestore,
  PaneSessionBase,
  PaneStreamAdmission
} from '../pane-session-field-groups'

export type HiddenOutputRestoreDrain = {
  drainPendingLiveChunksAfterSnapshot: (
    snapshotSeq: number | undefined
  ) => 'drained' | 'overflow' | 'refetch'
  armHiddenOutputRestoreForegroundDeadline: () => void
  rearmHiddenOutputRestoreInsteadOfWarning: (
    ptyId: string,
    reason: string,
    opts?: { snapshotPending?: boolean }
  ) => boolean
}

type HiddenOutputRestoreDrainSession = PaneSessionBase &
  HiddenOutputRestore &
  PaneStreamAdmission &
  Pick<
    ConnectPanePtySession,
    'noteHiddenOutputRestoreFloodBackpressure' | 'requestRemoteProgramRedraw'
  >

type PaneStreamPlace = Pick<
  ConnectPanePtySession,
  'transport' | 'streamPosition' | 'restoredSnapshot'
>

/** What to write for a queued status part, if anything. */
export function passStatusPart(
  { transport, streamPosition, restoredSnapshot }: PaneStreamPlace,
  { seq = 0, rawLength = 0 }: PendingHiddenOutputRestoreChunk
): string {
  const ptyId = transport.getPtyId()
  const written = ptyId ? streamPosition.passStatusPart(ptyId, seq - rawLength, seq) : null
  if (written === null) {
    return ''
  }
  restoredSnapshot.advanceTo(seq)
  return written
}

export function bindHiddenOutputRestoreDrain(session: HiddenOutputRestoreDrainSession): void {
  // 'drained' = painted all queued bytes; 'overflow' = queue blew its cap (stream outran fetch+replay); 'refetch' = offsets unmappable, need a fresher snapshot.
  session.drainPendingLiveChunksAfterSnapshot = function (
    snapshotSeq: number | undefined
  ): 'drained' | 'overflow' | 'refetch' {
    if (session.hiddenRestoreQueue.takeOverflow()) {
      discardPendingLiveChunksSalvagingQueries()
      return 'overflow'
    }
    // A chunk skipped after a gap left output only a fresher snapshot can repaint.
    let skippedAfterGap = false
    while (session.hiddenRestoreQueue.chunks.length > 0) {
      const chunks = session.hiddenRestoreQueue.takeAll()
      for (const [index, chunk] of chunks.entries()) {
        if (!chunk.data) {
          const written = passStatusPart(session, chunk)
          if (written) {
            session.writePtyOutputToXterm(written, true)
          }
          continue
        }
        const data = session.getChunkDataAfterSnapshot(chunk, snapshotSeq)
        if (data === null) {
          // Why: renderer-only OSC stripping makes raw seq offsets unmappable onto cleaned text; refetch instead of risking duplicate output.
          for (const discarded of chunks.slice(index)) {
            session.salvageRendererQueriesFromDiscardedRestoreData(discarded.data)
          }
          discardPendingLiveChunksSalvagingQueries()
          return 'refetch'
        }
        session.answerSnapshotCoveredQueries(
          chunk,
          Math.max(snapshotSeq ?? 0, chunk.coveredThroughSeq ?? 0) || undefined
        )
        // Why: advance the continuity point so reconciliation neither re-drops drained chunks as duplicates nor misreads the next live chunk as a gap.
        if (typeof chunk.seq === 'number') {
          session.restoredSnapshot.advanceTo(chunk.seq)
        }
        if (data) {
          const admitted = session.admitStreamBytes(data, chunk, { repairsOwnSkips: true })
          if (admitted === null) {
            skippedAfterGap = true
          } else {
            session.writePtyOutputToXterm(admitted, true)
          }
          session.rendererSequence.record(chunk)
        }
      }
      if (session.hiddenRestoreQueue.takeOverflow()) {
        discardPendingLiveChunksSalvagingQueries()
        return 'overflow'
      }
    }
    return skippedAfterGap ? 'refetch' : 'drained'
  }

  function discardPendingLiveChunksSalvagingQueries(): void {
    for (const chunk of session.hiddenRestoreQueue.takeAll()) {
      session.salvageRendererQueriesFromDiscardedRestoreData(chunk.data)
    }
  }

  session.armHiddenOutputRestoreForegroundDeadline = function (): void {
    const { ptyId } = session.hiddenRestore
    if (
      session.disposed ||
      session.hiddenRestore.foregroundDeadlineArmed ||
      !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) ||
      (isRemoteRuntimePtyId(ptyId) &&
        !session.hiddenRestore.isLegacyHost(ptyId) &&
        typeof session.transport.serializeBufferOutcome === 'function') ||
      !session.hiddenRestoreQueue.blocksOutput
    ) {
      return
    }
    if (ptyId === null || session.transport.getPtyId() !== ptyId) {
      return
    }
    const deadlineGeneration = session.hiddenRestore.generation
    // Why: only foreground output blocked behind recovery gets a deadline; hidden-time restore work has no user impact.
    session.hiddenRestore.armForegroundDeadline(() => {
      if (
        session.disposed ||
        session.hiddenRestore.generation !== deadlineGeneration ||
        session.hiddenRestore.ptyId !== ptyId ||
        !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current)
      ) {
        return
      }
      // A painted snapshot awaiting fit proves recovery answered, regardless of live queue size.
      const replayed = session.hiddenRestore.replayingSnapshot
      let preserveReplayState = false
      if (replayed) {
        session.restoredSnapshot.set(ptyId, replayed, replayed.paintsContent)
        const needsRepaint =
          session.hiddenRestoreQueue.overflowed ||
          session.hiddenRestore.needsSnapshotAfter(replayed.seq) ||
          session.hiddenRestoreQueue.chunks.some(
            (chunk) => chunk.data && session.getChunkDataAfterSnapshot(chunk, replayed.seq) === null
          )
        preserveReplayState = !needsRepaint
        if (needsRepaint) {
          session.noteHiddenOutputRestoreFloodBackpressure()
        }
      }
      session.abandonHiddenOutputRestoreAndDrainPendingForeground(ptyId, {
        quiet: replayed !== null,
        snapshotPending: replayed === null && session.hiddenRestore.inFlight !== null,
        preserveReplayState
      })
      requestInlineImageRedraw(session)
    })
  }

  // Arm one quiet host/main repaint before resetting the PTY ID, matching other flood-abandon paths.
  session.rearmHiddenOutputRestoreInsteadOfWarning = function (
    ptyId: string,
    reason: string,
    opts: { snapshotPending?: boolean } = {}
  ): boolean {
    // A local snapshot still in flight means main is slow; an explicit null answer keeps the immediate banner.
    if (!isRemoteExecutionHostPtyId(ptyId) && opts.snapshotPending !== true) {
      return false
    }
    const cycle = session.hiddenRestoreBudget.spendQuietRearm()
    if (cycle === null) {
      return false
    }
    recordTerminalFreezeBreadcrumb('restore-abandon-rearm', {
      id: redactPtyIdForDiagnostics(ptyId),
      reason,
      cycle
    })
    session.noteHiddenOutputRestoreFloodBackpressure()
    session.writeAbandonedRestoreGap()
    return true
  }
}
