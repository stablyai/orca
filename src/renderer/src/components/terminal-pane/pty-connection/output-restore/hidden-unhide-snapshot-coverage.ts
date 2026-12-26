import type { PtyModelRestoreNeededEvent } from '../../../../../../shared/terminal/replay/pty-model-restore-marker'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { HiddenRestoreProgress, PaneSessionBase } from '../pane-session-field-groups'

export type HiddenUnhideSnapshotCoverageSession = HiddenRestoreProgress &
  Pick<ConnectPanePtySession, 'noteHiddenOutputRestoreFloodBackpressure' | 'restoreFlood'>

export function handleUnhideRestoreBackpressure(
  session: HiddenUnhideSnapshotCoverageSession,
  event: PtyModelRestoreNeededEvent,
  previousDropEpisode: number | null
): void {
  if (
    event.reason !== 'unhide' ||
    session.hiddenRestore.inFlight === null ||
    // An in-flight restore for another PTY can't cover this marker; the quiet repaint is its only recovery.
    session.hiddenRestore.ptyId !== event.id ||
    typeof event.markerSeq !== 'number' ||
    !Number.isFinite(event.markerSeq)
  ) {
    if (session.hiddenRestore.ptyId === event.id) {
      session.hiddenRestore.dropUnhideCoverage()
    }
    session.noteHiddenOutputRestoreFloodBackpressure()
    return
  }
  if (
    previousDropEpisode === null ||
    !Number.isFinite(previousDropEpisode) ||
    previousDropEpisode !== event.hiddenDropEpisode ||
    session.restoreFlood.repaintPending
  ) {
    // Leave recovery to the quiet timer when this snapshot cannot retire the episode.
    session.hiddenRestore.dropUnhideCoverage()
    session.noteHiddenOutputRestoreFloodBackpressure()
    return
  }
  // A current or successor restore must cover the retained marker before finishing.
  session.hiddenRestore.requireUnhideCoverage(event.markerSeq)
  // Still backpressure: keep later markers gated, but the covering restore replaces the quiet repaint.
  session.restoreFlood.extend()
}

type RepairUnhandledMarkerSession = PaneSessionBase & HiddenUnhideSnapshotCoverageSession

export function repairUnhandledMarker(
  session: RepairUnhandledMarkerSession,
  task: Promise<void>,
  ptyId: string
): void {
  if (
    session.hiddenRestore.inFlight === task &&
    !session.disposed &&
    session.transport.getPtyId() === ptyId &&
    session.hiddenRestore.awaitsUnhideCoverage &&
    !session.hiddenRestore.needed &&
    !session.hiddenRestore.retryDeferred
  ) {
    session.hiddenRestore.dropUnhideCoverage()
    session.noteHiddenOutputRestoreFloodBackpressure()
  }
}
