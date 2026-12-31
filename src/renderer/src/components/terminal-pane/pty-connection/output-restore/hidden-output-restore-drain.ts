import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { recordTerminalFreezeBreadcrumb } from '@/lib/pane-manager/render-health/terminal-freeze-breadcrumbs'
import { redactPtyIdForDiagnostics } from '#shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { isRemoteExecutionHostPtyId } from '#shared/execution-host/remote-execution-host-pty-id'

import { shouldWritePtyOutputForeground } from '../output/foreground-output-visibility'

import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PendingHiddenOutputRestoreChunk } from './pending-hidden-output-restore-chunk'
import { answerQueriesOf } from './answered-queries'
import { requestInlineImageRedraw } from './hidden-inline-image-redraw'
import type {
  HiddenOutputRestore,
  PaneSessionBase,
  PaneStreamAdmission
} from '../pane-session-field-groups'

export type HiddenOutputRestoreDrain = {
  drainPendingLiveChunksAfterSnapshot: (snapshotSeq: number | undefined) => 'drained' | 'refetch'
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
    | 'noteHiddenOutputRestoreFloodBackpressure'
    | 'requestRemoteProgramRedraw'
    | 'sendDesktopQueryReplyImmediate'
    | 'terminalCapabilityRepliesDisposable'
    | 'respondToDiscardedPixelSizeQueries'
  >

/** What an image shows of `chunk` never gets to the terminal. */
export function settleShownPart(
  session: Pick<ConnectPanePtySession, 'settleCoveredOutput'>,
  { seq, coveredThroughSeq = 0 }: PendingHiddenOutputRestoreChunk,
  snapshotSeq = 0
): void {
  if (seq !== undefined) {
    session.settleCoveredOutput(Math.min(seq, Math.max(snapshotSeq, coveredThroughSeq)), {
      hasColors: snapshotSeq >= coveredThroughSeq
    })
  }
}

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
  // 'drained' = painted all queued bytes; 'refetch' = only a fresher snapshot can show what is missing.
  session.drainPendingLiveChunksAfterSnapshot = function (
    snapshotSeq: number | undefined
  ): 'drained' | 'refetch' {
    // What is still queued follows the lost output, so it stays for the fresher snapshot that shows the loss.
    if (session.hiddenRestoreQueue.lostOutputAfter(snapshotSeq)) {
      return 'refetch'
    }
    session.hiddenRestoreQueue.forgetLostOutput()
    // A chunk skipped after a gap left output only a fresher snapshot can repaint.
    let skippedAfterGap = false
    while (session.hiddenRestoreQueue.chunks.length > 0) {
      const chunks = session.hiddenRestoreQueue.takeAll()
      for (const [index, chunk] of chunks.entries()) {
        const uncovered = session.getChunkAfterSnapshot(chunk, snapshotSeq)
        if (uncovered === null) {
          // Without the text as it arrived there is no place to cut at; refetch instead of risking duplicate output.
          for (const discarded of chunks.slice(index)) {
            salvageQueries(discarded)
          }
          discardPendingLiveChunksSalvagingQueries()
          return 'refetch'
        }
        const { data, delivered } = uncovered
        settleShownPart(session, chunk, snapshotSeq)
        // Why: advance the continuity point so reconciliation neither re-drops drained chunks as duplicates nor misreads the next live chunk as a gap.
        if (typeof chunk.seq === 'number') {
          session.restoredSnapshot.advanceTo(chunk.seq)
        }
        if (data) {
          const admitted = session.admitStreamBytes(data, delivered, { repairsOwnSkips: true })
          if (admitted === null) {
            skippedAfterGap = true
          } else {
            session.writePtyOutputToXterm(admitted, true)
          }
          session.rendererSequence.record(delivered)
        } else if (!chunk.data) {
          const written = passStatusPart(session, chunk)
          if (written) {
            session.writePtyOutputToXterm(written, true)
          }
        }
      }
    }
    return skippedAfterGap ? 'refetch' : 'drained'
  }

  function salvageQueries(chunk: PendingHiddenOutputRestoreChunk): void {
    answerQueriesOf(session, chunk)
  }

  function discardPendingLiveChunksSalvagingQueries(): void {
    for (const chunk of session.hiddenRestoreQueue.takeAll()) {
      salvageQueries(chunk)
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
          session.hiddenRestoreQueue.lostOutputAfter(replayed.seq) ||
          session.hiddenRestore.needsSnapshotAfter(replayed.seq) ||
          session.hiddenRestoreQueue.chunks.some(
            (chunk) => session.getChunkAfterSnapshot(chunk, replayed.seq) === null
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
