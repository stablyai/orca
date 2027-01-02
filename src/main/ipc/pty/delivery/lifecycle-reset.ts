import type { PtyIpcSession } from '../session'
import {
  didFinishLoadHandler,
  didFinishLoadWebContents,
  setDidFinishLoadHandler
} from '../provider/listener-lifecycle'
import { tryGetProviderForPty } from '../../../providers/pty/registry'
import { settleSerializeRequest } from './serialize-requests'
import { clearDeliveryResyncProbeForSlot } from './accounting'
import { mainDeliveryBreadcrumbs } from '../../../pty/delivery/debug'
import { clearFlushTimerIfIdle, invalidatePendingPtyDrainClassification } from './flush'
import {
  collectRendererScopedHiddenPtyIdsForPredicate,
  resetRendererScopedHiddenPtyDeliveryStateForPredicate
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import { clearSlotTimers, type PtyWindowDeliverySlot } from './pty-window-holder'
import {
  activeRendererPtys,
  invalidatePendingPtyDrainPolicy,
  invalidatePendingPtyDrainPriority,
  rendererVisibilityKnownPtys,
  visibleRendererPtys,
  visibleRendererPtySince
} from '../../../pty/delivery/visibility-state'

export function clearDidFinishLoadHandler(): void {
  if (
    didFinishLoadHandler &&
    didFinishLoadWebContents &&
    !(
      typeof didFinishLoadWebContents.isDestroyed === 'function' &&
      didFinishLoadWebContents.isDestroyed()
    )
  ) {
    didFinishLoadWebContents.removeListener('did-finish-load', didFinishLoadHandler)
  }
  setDidFinishLoadHandler(null, null)
}

export function settlePendingSerializeRequestsForSlot(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): void {
  for (const [requestId, pending] of session.pendingSerializeRequests) {
    if (pending.expectedWebContents === slot.webContents) {
      settleSerializeRequest(session, requestId, null)
    }
  }
}

export function collectPtysHeldBySlot(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): Set<string> {
  const affectedPtys = new Set<string>(session.ptyWindowHolders.getExplicitPtyIdsForSlot(slot))
  const belongsToSlot = (id: string): boolean => session.ptyWindowHolders.resolveSlot(id) === slot
  for (const id of slot.deliveryAccountingByPty.keys()) {
    if (belongsToSlot(id)) {
      affectedPtys.add(id)
    }
  }
  if (slot.pendingHiddenOutputActivity) {
    for (const id of slot.pendingHiddenOutputActivity) {
      if (belongsToSlot(id)) {
        affectedPtys.add(id)
      }
    }
  }
  for (const id of session.pendingData.keys()) {
    if (belongsToSlot(id)) {
      affectedPtys.add(id)
    }
  }
  for (const id of activeRendererPtys) {
    if (belongsToSlot(id)) {
      affectedPtys.add(id)
    }
  }
  for (const id of visibleRendererPtys) {
    if (belongsToSlot(id)) {
      affectedPtys.add(id)
    }
  }
  for (const id of rendererVisibilityKnownPtys) {
    if (belongsToSlot(id)) {
      affectedPtys.add(id)
    }
  }
  for (const id of session.backgroundedDeliverySyncByPty.keys()) {
    if (belongsToSlot(id)) {
      affectedPtys.add(id)
    }
  }
  collectRendererScopedHiddenPtyIdsForPredicate(belongsToSlot, affectedPtys)
  return affectedPtys
}

export function notifyCreditReleased(session: PtyIpcSession): void {
  if (session.pendingDataFlushActive) {
    const reactivatedBlocked = session.pendingData.reactivateBlocked()
    session.pendingDataCreditReleasedDuringFlush ||= reactivatedBlocked
  } else {
    session.schedulePendingDataAfterCreditReport(true)
  }
}

/** Resets delivery state for one reloading or crashed window without affecting other windows. */
export function resetWindowDeliveryForLifecycleReset(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): void {
  mainDeliveryBreadcrumbs.record('renderer-lifecycle-reset')
  settlePendingSerializeRequestsForSlot(session, slot)
  let activePriorityChanged = false
  for (const id of activeRendererPtys) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      activeRendererPtys.delete(id)
      activePriorityChanged = true
    }
  }
  for (const id of visibleRendererPtys) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      visibleRendererPtys.delete(id)
      visibleRendererPtySince.delete(id)
    }
  }
  session.lastLifecycleResetClearedChars = slot.inFlightTotalChars
  session.rendererLifecycleResetCount += 1
  for (const [id, announced] of session.announcedSpawnedIncarnationByPty) {
    if (announced.webContents === slot.webContents) {
      session.announcedSpawnedIncarnationByPty.delete(id)
    }
  }
  for (const id of session.pendingData.keys()) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      session.producerFlowControl.release(id)
      session.deletePendingPtyData(id)
      session.pendingOverflowMarkedPtys.delete(id)
      session.rendererDeliveryRestoreNeededPtys.delete(id)
    }
  }
  clearFlushTimerIfIdle(session)
  clearDeliveryResyncProbeForSlot(slot)
  slot.deliveryResyncUnansweredWarnLogged = false
  if (slot.pendingHiddenOutputActivityTimer) {
    clearTimeout(slot.pendingHiddenOutputActivityTimer)
    slot.pendingHiddenOutputActivityTimer = null
  }
  slot.pendingHiddenOutputActivity = null
  let releasedTotal = 0
  for (const [id, accounting] of slot.deliveryAccountingByPty) {
    const inFlight = Math.max(0, accounting.sentChars - accounting.ackedChars)
    if (inFlight > 0) {
      releasedTotal += inFlight
      tryGetProviderForPty(id)?.acknowledgeDataEvent(id, inFlight)
    }
  }
  session.rendererInFlightTotalChars = Math.max(
    0,
    session.rendererInFlightTotalChars - Math.max(releasedTotal, slot.inFlightTotalChars)
  )
  slot.deliveryAccountingByPty.clear()
  slot.inFlightTotalChars = 0
  // Hold sends until the replacement dispatcher exists, or dropped sends recreate permanent debt.
  slot.dispatcherReady = false
  session.armDispatcherReadyWatchdog(slot)
  if (activePriorityChanged) {
    invalidatePendingPtyDrainPriority()
  }
}

/** Clears renderer-owned hidden/interest marks for one window on load or crash. */
export function resetWindowDeliveryGateState(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): void {
  const policyChanged = resetRendererScopedHiddenPtyDeliveryStateForPredicate(
    (id) => session.ptyWindowHolders.resolveSlot(id) === slot
  )
  if (policyChanged) {
    invalidatePendingPtyDrainPolicy()
  }
  for (const id of session.backgroundedDeliverySyncByPty.keys()) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      session.syncPtyBackgroundedDelivery(id, 'gate-reset')
    }
  }
}

/** Cleans up a closed/destroyed window and returns its PTYs to main (if live) without dropping queued output. */
export function handleWindowSlotDestroyed(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): void {
  settlePendingSerializeRequestsForSlot(session, slot)
  const affectedPtys = collectPtysHeldBySlot(session, slot)
  for (const id of affectedPtys) {
    activeRendererPtys.delete(id)
    visibleRendererPtys.delete(id)
    visibleRendererPtySince.delete(id)
    rendererVisibilityKnownPtys.delete(id)
  }
  resetRendererScopedHiddenPtyDeliveryStateForPredicate(
    (id) => session.ptyWindowHolders.resolveSlot(id) === slot
  )
  let releasedTotal = 0
  for (const [id, accounting] of slot.deliveryAccountingByPty) {
    const inFlight = Math.max(0, accounting.sentChars - accounting.ackedChars)
    if (inFlight > 0) {
      releasedTotal += inFlight
      tryGetProviderForPty(id)?.acknowledgeDataEvent(id, inFlight)
    }
  }
  session.rendererInFlightTotalChars = Math.max(
    0,
    session.rendererInFlightTotalChars - Math.max(releasedTotal, slot.inFlightTotalChars)
  )
  slot.deliveryAccountingByPty.clear()
  slot.inFlightTotalChars = 0
  clearSlotTimers(slot)
  session.ptyWindowHolders.removeSlot(slot)

  for (const id of affectedPtys) {
    const fallback = session.ptyWindowHolders.resolveLiveSlot(id)
    if (fallback) {
      session.syncPtyBackgroundedDelivery(id, 'window-closed')
      invalidatePendingPtyDrainClassification(session, id, !session.pendingDataFlushActive)
    } else {
      session.producerFlowControl.release(id)
      session.deletePendingPtyData(id)
      session.pendingOverflowMarkedPtys.delete(id)
      session.rendererDeliveryRestoreNeededPtys.delete(id)
    }
  }
  if (releasedTotal > 0) {
    notifyCreditReleased(session)
  }
  clearFlushTimerIfIdle(session)
}
