import { closeStartupQueryAuthorityForPty } from '../../../providers/pty/registry'
import { mainDeliveryBreadcrumbs } from '../../../pty/delivery/debug'
import { extractCompleteRendererQueryData } from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { DROPPED_QUERY_SALVAGE_MAX_CHARS } from '../../../pty/delivery/constants'
import { pendingPtyDataText } from '../../../pty/delivery/pending-pty-chunks'
import {
  isHiddenRendererPaneMounted,
  isHiddenRendererPty,
  markHiddenRendererPty,
  recordHiddenRendererPtyDataDrop,
  releaseWithheldHiddenDropMarker,
  shouldDropHiddenRendererPtyData,
  setRendererHiddenClaim,
  takeVisibleReportUnhideEpisode,
  unmarkHiddenRendererPty
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import { sealHiddenPtyTail } from '../../../pty/delivery/pty-hidden-delivery-tail'
import { pendingDrewInlineImage } from '../../../pty/delivery/pty-inline-image-output'
import { invalidatePendingPtyDrainPolicy } from '../../../pty/delivery/visibility-state'
import { sendModelRestoreNeededMarker, sendPtyHiddenOutputActivity } from './payload'
import type { PtyIpcSession } from '../session'
import type { PendingPtyData } from '../../../pty/delivery/pty-pending-data-drain-contract'

export function transitionHiddenRendererPtyDeliveryState(
  session: PtyIpcSession,
  id: string,
  hidden: boolean
): ReturnType<typeof unmarkHiddenRendererPty> & { droppable: boolean; policyChanged: boolean } {
  const settings = session.getSettings?.()
  const wasDroppable = shouldDropHiddenRendererPtyData(id, settings)
  let unmarked: ReturnType<typeof unmarkHiddenRendererPty> = { droppedWhileHidden: false }
  if (hidden) {
    markHiddenRendererPty(id)
  } else {
    unmarked = unmarkHiddenRendererPty(id)
  }
  const droppable = shouldDropHiddenRendererPtyData(id, settings)
  return { droppable, ...unmarked, policyChanged: wasDroppable !== droppable }
}

export function transitionSpawnHiddenRendererPtyDeliveryState(
  session: PtyIpcSession,
  id: string,
  hidden: boolean
): void {
  const transition = transitionHiddenRendererPtyDeliveryState(session, id, hidden)
  if (transition.policyChanged) {
    invalidatePendingPtyDrainPolicy(id)
  }
  // No 'unhide' follows this transition, so the withheld episode is reported as the gap it now is.
  if (transition.restoreMarkerWithheld) {
    sendModelRestoreNeededMarker(
      session,
      id,
      'hidden-drop',
      session.runtime?.parts.output.getPtyOutputSequence(id),
      transition.hiddenDropEpisode
    )
  }
}

/** Stops retaining a hidden PTY's tail once its bytes can no longer replay exactly, sending the 'hidden-drop' marker the episode withheld. */
export function invalidateHiddenRendererPtyTail(
  session: PtyIpcSession,
  id: string,
  markerSeq: number | undefined = session.runtime?.parts.output.getPtyOutputSequence(id)
): void {
  const episode = releaseWithheldHiddenDropMarker(id)
  if (episode !== undefined) {
    sendModelRestoreNeededMarker(session, id, 'hidden-drop', markerSeq, episode)
  }
}

/** Returns the drop episode whose 'unhide' marker was sent; `sentEpisode` was already sent by another reveal. */
export function revealHiddenRendererPty(
  session: PtyIpcSession,
  id: string,
  caller: string,
  sentEpisode?: number
): number | undefined {
  const transition = session.transitionHiddenRendererPtyDeliveryState(id, false)
  if (transition.policyChanged) {
    invalidatePendingPtyDrainPolicy(id)
  }
  session.syncPtyBackgroundedDelivery(id, caller)
  // Reload/remount can replace the marker consumer; repeat on reveal rather than lose recovery.
  if (!transition.droppedWhileHidden || transition.hiddenDropEpisode === sentEpisode) {
    return undefined
  }
  const markerSeq = session.runtime?.parts.output.getPtyOutputSequence(id)
  // The latch stays until the painted ACK either way; a tail the renderer cannot continue falls back to its snapshot.
  const sent = sendModelRestoreNeededMarker(
    session,
    id,
    'unhide',
    markerSeq,
    transition.hiddenDropEpisode,
    sealHiddenPtyTail(id, transition.hiddenTail, markerSeq),
    undefined,
    transition.droppedInlineImage
  )
  return sent ? transition.hiddenDropEpisode : undefined
}

/** Gated bytes never queue, so main's model left every queued query to the renderer at ingestion. */
function keepQueriesForMountedPane(
  session: PtyIpcSession,
  id: string,
  pending: PendingPtyData
): void {
  // A parked pane would answer at its next mount, and a remote view's own reply is accepted once the host pane hides.
  if (
    !isHiddenRendererPaneMounted(id) ||
    session.runtime?.parts.views.hasRemoteTerminalViewSubscriber(id)
  ) {
    return
  }
  // Queries only: a hidden pane ignores the sentinel's mode bytes, and scanning for them can take tens of ms.
  const sentinel: PendingPtyData =
    pending.droppedOutput === true
      ? pending
      : {
          data: extractCompleteRendererQueryData(
            pendingPtyDataText(pending),
            DROPPED_QUERY_SALVAGE_MAX_CHARS
          ),
          droppedOutput: true
        }
  if (sentinel.data) {
    session.setPendingPtyData(id, sentinel)
    session.schedulePendingDataFlush(0)
  }
}

/** Records a dropped hidden pending entry, tells the renderer the pane printed, and keeps its queries for the renderer. */
export function dropHiddenPendingPtyData(
  session: PtyIpcSession,
  id: string,
  pending: PendingPtyData
): ReturnType<typeof recordHiddenRendererPtyDataDrop> {
  const chars = pending.totalChars ?? pending.data.length
  const drop = recordHiddenRendererPtyDataDrop(
    id,
    chars,
    // A byte-cap sentinel carries no data yet stands for output the PTY printed.
    chars > 0 || pending.droppedOutput === true,
    undefined,
    pendingDrewInlineImage(pending)
  )
  if (drop.shouldEmitActivityNotice) {
    sendPtyHiddenOutputActivity(session, id)
  }
  keepQueriesForMountedPane(session, id, pending)
  return drop
}

export type HiddenRendererPtyClaim = {
  id: string
  hidden: boolean
  retainGraphics?: boolean
  retainTail?: boolean
}

export function updateHiddenRendererPtyClaim(
  session: PtyIpcSession,
  args: HiddenRendererPtyClaim
): void {
  if (typeof args.id !== 'string' || !args.id) {
    return
  }
  mainDeliveryBreadcrumbs.recordGate(args.hidden === true ? 'gate-mark' : 'gate-unmark', args.id)
  const wasDroppable = shouldDropHiddenRendererPtyData(args.id, session.getSettings?.())
  setRendererHiddenClaim(
    args.id,
    args.hidden === true,
    args.retainGraphics === true,
    args.retainTail === true
  )
  if (args.hidden === true && args.retainTail !== true) {
    // Transitioning from mounted hidden pane to parked-only drops tail eligibility and flushes any withheld marker.
    invalidateHiddenRendererPtyTail(session, args.id)
  }
  if (args.hidden !== true) {
    revealHiddenRendererPty(
      session,
      args.id,
      'gate-unmark',
      takeVisibleReportUnhideEpisode(args.id)
    )
    return
  }
  if (!isHiddenRendererPty(args.id)) {
    takeVisibleReportUnhideEpisode(args.id)
  }
  const transition = session.transitionHiddenRendererPtyDeliveryState(args.id, true)
  closeStartupQueryAuthorityForPty(args.id)
  // Newly hidden queued bytes can drop despite ACK starvation; reveal restores their model snapshot.
  const pending = session.pendingData.get(args.id)
  if (pending && transition.droppable) {
    session.pendingData.delete(args.id)
    session.pendingOverflowMarkedPtys.delete(args.id)
    const drop = dropHiddenPendingPtyData(session, args.id, pending)
    session.updateProducerFlowControl(args.id)
    if (drop.shouldEmitRestoreMarker) {
      sendModelRestoreNeededMarker(
        session,
        args.id,
        'hidden-drop',
        session.runtime?.parts.output.getPtyOutputSequence(args.id),
        drop.hiddenDropEpisode
      )
    }
  }
  if (wasDroppable !== transition.droppable) {
    invalidatePendingPtyDrainPolicy(args.id)
  }
  session.syncPtyBackgroundedDelivery(args.id, 'gate-mark')
}
