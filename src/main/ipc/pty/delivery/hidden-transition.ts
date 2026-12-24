import { closeStartupQueryAuthorityForPty } from '../provider/registry'
import { mainDeliveryBreadcrumbs } from './debug'
import { toDroppedOutputSentinel } from './pending'
import { pendingPtyDataText } from './pending-pty-chunks'
import type { PendingPtyData } from './pty-pending-data-drain-contract'
import {
  isHiddenRendererPty,
  isRendererRetainingGraphics,
  markHiddenRendererPty,
  recordHiddenRendererPtyDataDrop,
  releaseWithheldHiddenDropMarker,
  shouldDropHiddenRendererPtyData,
  setRendererHiddenClaim,
  takeVisibleReportUnhideEpisode,
  unmarkHiddenRendererPty
} from './pty-hidden-delivery-gate'
import { sealHiddenPtyTail } from './pty-hidden-delivery-tail'
import { hasInlineImageOutput } from './pty-inline-image-output'
import { invalidatePendingPtyDrainPolicy } from './visibility-state'
import { sendModelRestoreNeededMarker, sendPtyHiddenOutputActivity } from './payload'
import type { PtyIpcSession } from '../session'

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
      session.runtime?.getPtyOutputSequence(id),
      transition.hiddenDropEpisode
    )
  }
}

/** Stops retaining a hidden PTY's tail once its bytes can no longer replay exactly, sending the 'hidden-drop' marker the episode withheld. */
export function invalidateHiddenRendererPtyTail(
  session: PtyIpcSession,
  id: string,
  markerSeq: number | undefined = session.runtime?.getPtyOutputSequence(id)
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
  const markerSeq = session.runtime?.getPtyOutputSequence(id)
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

/** Records a dropped hidden pending entry and tells the renderer the pane printed; a byte-cap sentinel carries no data yet stands for printed output. */
export function dropHiddenPendingPtyData(
  session: PtyIpcSession,
  id: string,
  pending: PendingPtyData
): ReturnType<typeof recordHiddenRendererPtyDataDrop> {
  const chars = pending.totalChars ?? pending.data.length
  const drop = recordHiddenRendererPtyDataDrop(
    id,
    chars,
    chars > 0 || pending.droppedOutput === true,
    undefined,
    hasInlineImageOutput(pendingPtyDataText(pending), pending.startEscapeBoundary ?? null)
  )
  if (drop.shouldEmitActivityNotice) {
    sendPtyHiddenOutputActivity(session, id)
  }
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
  const wasRetainingGraphics = isRendererRetainingGraphics(args.id)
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
    // Queries queued while retaining were assigned to the renderer at ingestion.
    if (wasRetainingGraphics) {
      const sentinel = pending.droppedOutput === true ? pending : toDroppedOutputSentinel(pending)
      if (sentinel.data) {
        session.setPendingPtyData(args.id, sentinel)
        session.schedulePendingDataFlush(0)
      }
    }
    session.updateProducerFlowControl(args.id)
    session.pendingOverflowMarkedPtys.delete(args.id)
    const drop = dropHiddenPendingPtyData(session, args.id, pending)
    if (drop.shouldEmitRestoreMarker) {
      sendModelRestoreNeededMarker(
        session,
        args.id,
        'hidden-drop',
        session.runtime?.getPtyOutputSequence(args.id),
        drop.hiddenDropEpisode
      )
    }
  }
  if (wasDroppable !== transition.droppable) {
    invalidatePendingPtyDrainPolicy(args.id)
  }
  session.syncPtyBackgroundedDelivery(args.id, 'gate-mark')
}
