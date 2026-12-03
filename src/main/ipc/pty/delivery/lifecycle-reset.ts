import type { PtyIpcSession, PtyRendererDelivery } from '../session'
import {
  didFinishLoadHandler,
  didFinishLoadWebContents,
  setDidFinishLoadHandler
} from '../provider/listener-lifecycle'
import { tryGetProviderForPty } from '../provider/registry'
import { settleSerializeRequest } from '../ipc/serialize-buffer'
import { clearDeliveryResyncProbeForSlot } from './accounting'
import { mainDeliveryBreadcrumbs, resetRendererDeliveryAccountingForLifecycleReset } from './debug'
import { clearFlushTimerIfIdle, invalidatePendingPtyDrainClassification } from './flush'
import {
  detachPtyHiddenGateStateForWindowMove,
  resetRendererScopedHiddenPtyDeliveryStateForPredicate
} from './pty-hidden-delivery-gate'
import { clearSlotTimers, type PtyWindowDeliverySlot } from './pty-window-holder'
import {
  activeRendererPtys,
  invalidatePendingPtyDrainPolicy,
  invalidatePendingPtyDrainPriority,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from './visibility-state'

export function clearDidFinishLoadHandler(): void {
  if (didFinishLoadHandler && didFinishLoadWebContents) {
    didFinishLoadWebContents.removeListener('did-finish-load', didFinishLoadHandler)
  }
  setDidFinishLoadHandler(null, null)
}

/** Used during re-registration to flush outgoing session visibility and delivery accounting. */
export function markRendererPtysHiddenForRendererLifecycleReset(): void {
  mainDeliveryBreadcrumbs.record('renderer-lifecycle-reset')
  const activePriorityChanged = activeRendererPtys.size > 0
  activeRendererPtys.clear()
  visibleRendererPtys.clear()
  resetRendererDeliveryAccountingForLifecycleReset()
  if (activePriorityChanged) {
    invalidatePendingPtyDrainPriority()
  }
}

/** Resets delivery state for one reloading or crashed window without affecting other windows. */
export function resetWindowDeliveryForLifecycleReset(
  session: PtyIpcSession,
  slot: PtyWindowDeliverySlot
): void {
  mainDeliveryBreadcrumbs.record('renderer-lifecycle-reset')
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
    }
  }
  session.lastLifecycleResetClearedChars = slot.inFlightTotalChars
  session.rendererLifecycleResetCount += 1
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
  session.rendererInFlightTotalChars = Math.max(
    0,
    session.rendererInFlightTotalChars - slot.inFlightTotalChars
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
  for (const [requestId, pending] of session.pendingSerializeRequests) {
    if (pending.expectedWebContents === slot.window.webContents) {
      settleSerializeRequest(session, requestId, null)
    }
  }
  const affectedPtys = new Set<string>(session.ptyWindowHolders.getExplicitPtyIdsForSlot(slot))
  for (const id of session.pendingData.keys()) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      affectedPtys.add(id)
    }
  }
  for (const id of slot.deliveryAccountingByPty.keys()) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      affectedPtys.add(id)
    }
  }
  for (const id of activeRendererPtys) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      affectedPtys.add(id)
      activeRendererPtys.delete(id)
    }
  }
  for (const id of visibleRendererPtys) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      affectedPtys.add(id)
      visibleRendererPtys.delete(id)
    }
  }
  for (const id of rendererVisibilityKnownPtys) {
    if (session.ptyWindowHolders.resolveSlot(id) === slot) {
      affectedPtys.add(id)
      rendererVisibilityKnownPtys.delete(id)
    }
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
  clearFlushTimerIfIdle(session)
}

/** Moves a PTY to targetWindow (or main when null) using attach-before-detach ordering. */
export function movePtyToWindow(
  session: PtyIpcSession,
  ptyId: string,
  targetWindow: PtyRendererDelivery | null
): boolean {
  return session.ptyWindowHolders.movePty(ptyId, targetWindow, (id, previousSlot, nextSlot) => {
    if (!nextSlot.dispatcherReady && !nextSlot.dispatcherReadyWatchdogTimer) {
      session.armDispatcherReadyWatchdog(nextSlot)
    }
    let releasedInFlight = 0
    if (previousSlot) {
      previousSlot.pendingHiddenOutputActivity?.delete(id)
      const prevAccounting = previousSlot.deliveryAccountingByPty.get(id)
      if (prevAccounting) {
        releasedInFlight = Math.max(0, prevAccounting.sentChars - prevAccounting.ackedChars)
        if (releasedInFlight > 0) {
          // Keep sentChars === ackedChars so cumulative ACKs stay aligned if this PTY returns later.
          prevAccounting.ackedChars = prevAccounting.sentChars
          previousSlot.inFlightTotalChars = Math.max(
            0,
            previousSlot.inFlightTotalChars - releasedInFlight
          )
          session.rendererInFlightTotalChars = Math.max(
            0,
            session.rendererInFlightTotalChars - releasedInFlight
          )
          tryGetProviderForPty(id)?.acknowledgeDataEvent(id, releasedInFlight)
        }
      }
    }
    activeRendererPtys.delete(id)
    visibleRendererPtys.delete(id)
    rendererVisibilityKnownPtys.delete(id)
    detachPtyHiddenGateStateForWindowMove(id)
    session.syncPtyBackgroundedDelivery(id, 'window-move')
    invalidatePendingPtyDrainClassification(session, id, !session.pendingDataFlushActive)
    if (releasedInFlight > 0) {
      if (session.pendingDataFlushActive) {
        const reactivatedBlocked = session.pendingData.reactivateBlocked()
        session.pendingDataCreditReleasedDuringFlush ||= reactivatedBlocked
      } else {
        session.schedulePendingDataAfterCreditReport(true)
      }
    }
  })
}
