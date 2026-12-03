import type { PtyIpcSession, PtyRendererDelivery } from '../session'
import { tryGetProviderForPty } from '../provider/registry'
import { clearDeliveryResyncProbeForSlot } from './accounting'
import {
  clearDispatcherReadyWatchdogForSlot,
  clearFlushTimerIfIdle,
  invalidatePendingPtyDrainClassification
} from './flush'
import { detachPtyHiddenGateStateForWindowMove } from './pty-hidden-delivery-gate'
import {
  isPtyRendererWindowLive,
  isPtyWindowSlotLive,
  type MovePtyToWindowOptions,
  type PtyWindowDeliverySlot
} from './pty-window-holder'
import {
  activeRendererPtys,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from './visibility-state'
import {
  collectPtysHeldBySlot,
  notifyCreditReleased,
  settlePendingSerializeRequestsForSlot
} from './lifecycle-reset'

/** Releases the outgoing slot's credit, accounting, and view marks for one detached PTY. */
export function detachPtyFromSlot(
  session: PtyIpcSession,
  id: string,
  previousSlot: PtyWindowDeliverySlot | null,
  reason = 'window-move'
): number {
  let releasedInFlight = 0
  if (previousSlot) {
    previousSlot.pendingHiddenOutputActivity?.delete(id)
    const prevAccounting = previousSlot.deliveryAccountingByPty.get(id)
    if (prevAccounting) {
      releasedInFlight = Math.max(0, prevAccounting.sentChars - prevAccounting.ackedChars)
      previousSlot.deliveryAccountingByPty.delete(id)
      if (releasedInFlight > 0) {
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
    if (isPtyWindowSlotLive(previousSlot)) {
      try {
        previousSlot.webContents.send('pty:detached', { id })
      } catch {
        // A disposing window needs no detach notice.
      }
    }
  }
  activeRendererPtys.delete(id)
  visibleRendererPtys.delete(id)
  rendererVisibilityKnownPtys.delete(id)
  detachPtyHiddenGateStateForWindowMove(id)
  session.syncPtyBackgroundedDelivery(id, reason)
  invalidatePendingPtyDrainClassification(session, id, !session.pendingDataFlushActive)
  return releasedInFlight
}

/** Rebinds the default (main) window slot, detaching only the PTYs the previous default held. */
export function setDefaultPtyWindow(
  session: PtyIpcSession,
  window: PtyRendererDelivery | null | undefined
): PtyWindowDeliverySlot | null {
  const previousSlot = session.ptyWindowHolders.getDefaultSlot()
  const nextWindow = window && isPtyRendererWindowLive(window) ? window : null
  if (!nextWindow && !previousSlot) {
    return null
  }
  if (nextWindow && previousSlot && previousSlot.window === nextWindow) {
    return previousSlot
  }
  const affectedPtys = previousSlot ? collectPtysHeldBySlot(session, previousSlot) : null
  const nextSlot = session.ptyWindowHolders.setDefaultWindow(nextWindow)
  if (nextSlot && !nextSlot.dispatcherReady && !nextSlot.dispatcherReadyWatchdogTimer) {
    session.armDispatcherReadyWatchdog(nextSlot)
  }
  if (previousSlot && previousSlot !== nextSlot) {
    settlePendingSerializeRequestsForSlot(session, previousSlot)
    clearDeliveryResyncProbeForSlot(previousSlot)
    clearDispatcherReadyWatchdogForSlot(previousSlot)
    let releasedTotal = 0
    if (affectedPtys) {
      for (const id of affectedPtys) {
        releasedTotal += detachPtyFromSlot(session, id, previousSlot, 'default-window-change')
        if (!nextSlot) {
          session.producerFlowControl.release(id)
          session.deletePendingPtyData(id)
          session.pendingOverflowMarkedPtys.delete(id)
          session.rendererDeliveryRestoreNeededPtys.delete(id)
        }
      }
    }
    if (releasedTotal > 0) {
      notifyCreditReleased(session)
    }
    clearFlushTimerIfIdle(session)
  }
  return nextSlot
}

/** Moves a PTY to targetWindow (or main when null) using attach-before-detach ordering. */
export function movePtyToWindow(
  session: PtyIpcSession,
  ptyId: string,
  targetWindow: PtyRendererDelivery | null,
  options?: MovePtyToWindowOptions
): boolean {
  const moved = session.ptyWindowHolders.movePty(
    ptyId,
    targetWindow,
    (id, previousSlot, nextSlot) => {
      if (!nextSlot.dispatcherReady && !nextSlot.dispatcherReadyWatchdogTimer) {
        session.armDispatcherReadyWatchdog(nextSlot)
      }
      const releasedInFlight = detachPtyFromSlot(session, id, previousSlot, 'window-move')
      if (releasedInFlight > 0) {
        notifyCreditReleased(session)
      }
    }
  )
  if (moved && options?.heldInput) {
    void session.writePtyInput({
      id: ptyId,
      data: options.heldInput,
      inputKind: 'driving'
    })
  }
  return moved
}
