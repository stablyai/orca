import { PTY_DISPATCHER_READY_WATCHDOG_MS } from './constants'
import { isPtyWindowSlotLive, type PtyWindowDeliverySlot } from './pty-window-holder'

export function clearDispatcherReadyWatchdogForSlot(slot: PtyWindowDeliverySlot): void {
  if (slot.dispatcherReadyWatchdogTimer) {
    clearTimeout(slot.dispatcherReadyWatchdogTimer)
    slot.dispatcherReadyWatchdogTimer = null
  }
}

export function watchDispatcherReady(slot: PtyWindowDeliverySlot, onForced: () => void): void {
  clearDispatcherReadyWatchdogForSlot(slot)
  if (!isPtyWindowSlotLive(slot)) {
    return
  }
  // A lost readiness handshake must not hold output forever; unref the recovery watchdog.
  slot.dispatcherReadyWatchdogTimer = setTimeout(() => {
    slot.dispatcherReadyWatchdogTimer = null
    if (slot.dispatcherReady || !isPtyWindowSlotLive(slot)) {
      return
    }
    slot.dispatcherReady = true
    onForced()
  }, PTY_DISPATCHER_READY_WATCHDOG_MS)
  slot.dispatcherReadyWatchdogTimer.unref?.()
}
