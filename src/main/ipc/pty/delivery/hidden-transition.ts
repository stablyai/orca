import { closeStartupQueryAuthorityForPty } from '../provider/registry'
import { redactPtyIdForDiagnostics } from '../../../../shared/terminal/pty/diagnostics/pty-delivery-diagnostics'
import { mainDeliveryBreadcrumbs } from './debug'
import { extractCompleteRendererQueryData } from '../../../../shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { DROPPED_QUERY_SALVAGE_MAX_CHARS } from './constants'
import {
  isHiddenRendererPty,
  markHiddenRendererPty,
  recordHiddenPendingPtyDataDrop,
  shouldDropHiddenRendererPtyData,
  setRendererHiddenClaim,
  takeVisibleReportUnhideEpisode,
  unmarkHiddenRendererPty
} from './pty-hidden-delivery-gate'
import { invalidatePendingPtyDrainPolicy } from './visibility-state'
import { sendModelRestoreNeededMarker, sendPtyHiddenOutputActivity } from './payload'
import type { PtyIpcSession } from '../session'
import type { PendingPtyData } from './pty-pending-data-drain-contract'

export function transitionHiddenRendererPtyDeliveryState(
  session: PtyIpcSession,
  id: string,
  hidden: boolean
): {
  droppable: boolean
  droppedWhileHidden: boolean
  hiddenDropEpisode?: number
  policyChanged: boolean
} {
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
  const sent = sendModelRestoreNeededMarker(
    session,
    id,
    'unhide',
    session.runtime?.getPtyOutputSequence(id),
    transition.hiddenDropEpisode
  )
  return sent ? transition.hiddenDropEpisode : undefined
}

/** Records a dropped hidden pending entry, tells the renderer the pane printed, and keeps its queries for the renderer. */
export function dropHiddenPendingPtyData(
  session: PtyIpcSession,
  id: string,
  pending: PendingPtyData
): ReturnType<typeof recordHiddenPendingPtyDataDrop> {
  const drop = recordHiddenPendingPtyDataDrop(id, pending)
  if (drop.shouldEmitActivityNotice) {
    sendPtyHiddenOutputActivity(session, id)
  }
  // Gated bytes never queue, so main's model left every queued query to the renderer at ingestion.
  // Only queries: a hidden pane only salvages them, and gate-managed panes ignore byte mode-2031.
  const sentinel: PendingPtyData =
    pending.droppedOutput === true
      ? pending
      : {
          data: extractCompleteRendererQueryData(pending.data, DROPPED_QUERY_SALVAGE_MAX_CHARS),
          droppedOutput: true
        }
  if (sentinel.data) {
    session.setPendingPtyData(id, sentinel)
    session.schedulePendingDataFlush(0)
  }
  return drop
}

export type HiddenRendererPtyClaim = { id: string; hidden: boolean; retainGraphics?: boolean }

export function updateHiddenRendererPtyClaim(
  session: PtyIpcSession,
  args: HiddenRendererPtyClaim
): void {
  if (typeof args.id !== 'string' || !args.id) {
    return
  }
  mainDeliveryBreadcrumbs.record(args.hidden === true ? 'gate-mark' : 'gate-unmark', {
    id: redactPtyIdForDiagnostics(args.id)
  })
  const wasDroppable = shouldDropHiddenRendererPtyData(args.id, session.getSettings?.())
  setRendererHiddenClaim(args.id, args.hidden === true, args.retainGraphics === true)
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
