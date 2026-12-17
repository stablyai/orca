import type { PtyIpcSession, PtyRendererDelivery } from '../session'
import { windowHearsPty } from '../../../runtime/client/events/window-relay-guard'
import { tryGetProviderForPty } from '../provider/registry'
import { clearDeliveryResyncProbeForSlot } from './accounting'
import {
  clearDispatcherReadyWatchdogForSlot,
  clearFlushTimerIfIdle,
  invalidatePendingPtyDrainClassification
} from './flush'
import { detachPtyHiddenGateStateForWindowMove } from './pty-hidden-delivery-gate'
import { writeHeldInputAfterMove } from './pty-held-input-drain'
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
  reason = 'window-move',
  hasNextSlot = true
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
    if (isPtyWindowSlotLive(previousSlot) && windowHearsPty(id)) {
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
  // Without a live receiver, skip foreground resync so hidden daemon PTYs stay backgrounded on close.
  if (hasNextSlot) {
    session.syncPtyBackgroundedDelivery(id, reason)
    invalidatePendingPtyDrainClassification(session, id, !session.pendingDataFlushActive)
  }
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
    const hasNextSlot = nextSlot !== null
    if (affectedPtys) {
      for (const id of affectedPtys) {
        releasedTotal += detachPtyFromSlot(
          session,
          id,
          previousSlot,
          'default-window-change',
          hasNextSlot
        )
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

export function completePtyWindowMove(
  session: PtyIpcSession,
  id: string,
  previous: PtyWindowDeliverySlot | null,
  next: PtyWindowDeliverySlot | null,
  options?: MovePtyToWindowOptions
): void | Promise<void> {
  if (previous !== next) {
    const released = detachPtyFromSlot(session, id, previous, 'window-move', next !== null)
    if (released > 0) {
      notifyCreditReleased(session)
    }
  }
  if (!next) {
    session.producerFlowControl.release(id)
    session.deletePendingPtyData(id)
    session.pendingOverflowMarkedPtys.delete(id)
    session.rendererDeliveryRestoreNeededPtys.delete(id)
    clearFlushTimerIfIdle(session)
  }
  if (options?.heldInput?.length) {
    return writeHeldInputAfterMove(
      session,
      id,
      options.heldInput,
      previous,
      next,
      options.onHeldInputRefused
    )
  }
}
