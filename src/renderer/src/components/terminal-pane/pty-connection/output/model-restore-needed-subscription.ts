import {
  answerSixelReadQueries,
  discardDeferredSixelReads
} from '@/lib/pane-manager/terminal-rendering/pane-inline-images'
import * as unhideCoverage from '../output-restore/hidden-unhide-snapshot-coverage'
import { isRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { recordTerminalFreezeBreadcrumb } from '../../render-health/diagnostics/terminal-freeze-breadcrumbs'
import { redactPtyIdForDiagnostics } from '../../../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { RESET_AFTER_BYTE_GAP } from '../../../../../../shared/terminal/protocol/input-modes/terminal-mode-reset-profiles'
import {
  ownsPtyRendererQueries,
  registerPtyModelRestoreNeededHandler
} from '../../pty-transport/delivery/pty-model-restore-channel'
import { isPtyDataHandlerShutdownPending } from '../../pty-transport/shutdown/pty-shutdown-data-suspension'
import type { PtyModelRestoreNeededEvent } from '../../../../../../shared/terminal/replay/pty-model-restore-marker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { HiddenUnhideSnapshotCoverageSession } from '../output-restore/hidden-unhide-snapshot-coverage'
import {
  replayHiddenOutputTail,
  type HiddenOutputTailReplaySession
} from '../output-restore/hidden-output-tail-replay'
import { retainsHiddenGraphics } from './hidden-graphics-delivery'
import { shouldWritePtyOutputForeground } from './foreground-output-visibility'

export type ModelRestoreNeededSubscription = {
  modelRestoreSubscribedPtyId: string | null
  unregisterModelRestoreNeeded: (() => void) | null
}

export type ModelRestoreNeededSubscriptionSession = HiddenOutputTailReplaySession &
  HiddenUnhideSnapshotCoverageSession &
  ModelRestoreNeededSubscription &
  Pick<
    ConnectPanePtySession,
    | 'hiddenOutputRestoreLatestDropEpisode'
    | 'hiddenOutputRestoreDisclosedGap'
    | 'writePtyOutputToXterm'
    | 'markHiddenOutputRestoreAfterGap'
    | 'agentCompletionCoordinator'
  >

export function bindModelRestoreNeededSubscription(
  session: ModelRestoreNeededSubscriptionSession
): (ptyId: string | null) => void {
  function ownsView(ptyId: string): boolean {
    return (
      !session.disposed &&
      ptyId === session.transport.getPtyId() &&
      session.deps.paneTransportsRef.current.get(session.pane.id) === session.transport
    )
  }

  function handleModelRestoreNeededMarker(event: PtyModelRestoreNeededEvent): void {
    if (!ownsView(event.id)) {
      return
    }
    const episode = typeof event.hiddenDropEpisode === 'number' ? event.hiddenDropEpisode : null
    if (
      event.reason === 'unhide' &&
      !shouldWritePtyOutputForeground(session.deps.isVisibleRef.current) &&
      retainsHiddenGraphics(session.transport, event.id)
    ) {
      // A late reveal notification cannot invalidate the pane's current hide claim.
      return
    }
    const previousDropEpisode = session.hiddenOutputRestoreLatestDropEpisode
    // Ignore only repeats of the disclosed gap episode; unknown markers may prove new loss and must recover.
    const disclosed = session.hiddenOutputRestoreDisclosedGap
    if (
      episode !== null &&
      disclosed !== null &&
      disclosed.ptyId === session.transport.getPtyId() &&
      disclosed.episode === episode
    ) {
      return
    }
    if (
      event.reason !== 'unhide' &&
      episode === null &&
      typeof event.markerSeq === 'number' &&
      session.restoredSnapshotBaselinePtyId === event.id &&
      session.restoredSnapshotBaselineSeq !== null &&
      event.markerSeq <= session.restoredSnapshotBaselineSeq
    ) {
      return
    }
    if (episode !== null) {
      session.hiddenOutputRestoreLatestDropEpisode = episode
    }
    recordTerminalFreezeBreadcrumb('restore-marker', {
      id: redactPtyIdForDiagnostics(session.transport.getPtyId() ?? '')
    })
    // No byte was lost when xterm continues exactly where the tail starts, so skip the gap reset and the snapshot.
    if (
      event.reason === 'unhide' &&
      episode !== null &&
      event.hiddenTail &&
      replayHiddenOutputTail(session, event.id, episode, event.hiddenTail)
    ) {
      return
    }
    // Why: dropped bytes invalidate cross-chunk carry — a partial OSC-9999 prefix spanning the gap would corrupt the next live chunk.
    session.transport.resetCrossChunkParserState?.()
    // Why gated (rc.7.perf loop): on a visible pane these markers come from our own restore starving ACKs; re-arming per marker kept the fetch loop alive all flood, so defer to one post-flood repaint.
    if (session.isForegroundRestoreBackpressureContext()) {
      unhideCoverage.handleUnhideRestoreBackpressure(session, event, previousDropEpisode)
      return
    }
    // Ground the pen at the proven gap: lost resets can leak bold into later cells (STA-4042). Skip flood markers because snapshot replay already grounds them.
    session.streamPosition.invalidate({ grounded: true })
    session.writePtyOutputToXterm(RESET_AFTER_BYTE_GAP, true)
    // Capture restore state before marking synchronously starts one; a mid-restore drop needs a newer snapshot.
    const restoreWasInFlight = session.hiddenOutputRestoreInFlight !== null
    if (event.reason === 'unhide') {
      session.markHiddenOutputRestoreNeeded()
    } else {
      session.markHiddenOutputRestoreAfterGap(event.id)
    }
    if (restoreWasInFlight) {
      session.hiddenOutputRestoreFreshSnapshotNeeded = true
    }
  }

  return (ptyId) => {
    if (session.modelRestoreSubscribedPtyId === ptyId) {
      return
    }
    session.unregisterModelRestoreNeeded?.()
    session.unregisterModelRestoreNeeded = null
    // Marker bookkeeping is per PTY stream, like the restore state itself.
    session.hiddenOutputRestoreLatestDropEpisode = null
    session.hiddenOutputRestoreDisclosedGap = null
    session.modelRestoreSubscribedPtyId = ptyId
    // Only streams through local main have markers; remote-runtime transports are unaffected.
    if (ptyId && !isRemoteRuntimePtyId(ptyId)) {
      const answer = (data: string): void => {
        if (
          !ownsPtyRendererQueries(ptyId, answer) ||
          isPtyDataHandlerShutdownPending(ptyId) ||
          !ownsView(ptyId) ||
          !session.canSendDesktopQueryReply()
        ) {
          return
        }
        // The live addon emits onData synchronously, even while xterm is replaying older bytes.
        const replies: string[] = []
        session.hiddenSixelReplies = replies
        try {
          answerSixelReadQueries(session.pane.terminal, data, answer)
        } finally {
          session.hiddenSixelReplies = undefined
        }
        if (replies.length) {
          session.transport.sendHiddenQueryReplies?.(replies.join(''))
        }
      }
      session.unregisterModelRestoreNeeded = registerPtyModelRestoreNeededHandler(
        ptyId,
        handleModelRestoreNeededMarker,
        () => session.agentCompletionCoordinator.observeHiddenOutputActivity(),
        { answer, discard: () => discardDeferredSixelReads(session.pane.terminal) }
      )
    }
  }
}
