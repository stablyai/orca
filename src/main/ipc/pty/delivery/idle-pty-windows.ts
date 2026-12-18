import {
  mainDeliveryBreadcrumbs,
  EMPTY_PTY_RENDERER_DELIVERY_DEBUG_SNAPSHOT,
  setReadPtyRendererDeliveryDebugSnapshot
} from './debug'
import {
  clearDispatcherReadyWatchdogForSlot,
  watchDispatcherReady
} from './dispatcher-ready-watchdog'
import {
  PtyWindowHolderRegistry,
  setActivePtyWindowHolderBridges,
  type PtyWindowDeliverySlot
} from './pty-window-holder'
import type { PtyIpcSession, PtyRendererDelivery } from '../session'
import type { PtyInputQueue } from '../input-queue'
import { createPtyWindowMoveHandler, type DrainHeldInput } from './commit-pty-window-move'

// Window identity, readiness and ownership exist even when there is no terminal to deliver to.
export function installIdlePtyWindows(inputQueue: PtyInputQueue, drain: DrainHeldInput) {
  const holders = new PtyWindowHolderRegistry()
  const counters = { rendererLifecycleResetCount: 0, rendererDispatcherReadyForcedCount: 0 }
  let session: PtyIpcSession | undefined
  let disposed = false
  setReadPtyRendererDeliveryDebugSnapshot(() => ({
    ...EMPTY_PTY_RENDERER_DELIVERY_DEBUG_SNAPSHOT,
    ...counters,
    rendererPtyDispatcherReady: holders.isDefaultOrAnyWindowReady()
  }))

  function watch(slot: PtyWindowDeliverySlot): void {
    watchDispatcherReady(slot, () => {
      const current = session ?? counters
      current.rendererDispatcherReadyForcedCount++
      session?.pendingData.reactivateBlocked()
      session?.schedulePendingDataFlush(0)
    })
  }

  function setDefaultWindow(window: PtyRendererDelivery | null | undefined): void {
    const previous = holders.getDefaultSlot()
    const next = holders.setDefaultWindow(window)
    if (previous && previous !== next) {
      clearDispatcherReadyWatchdogForSlot(previous)
    }
    if (next && !next.dispatcherReady && !next.dispatcherReadyWatchdogTimer) {
      watch(next)
    }
  }

  function recordReset(): void {
    mainDeliveryBreadcrumbs.record('renderer-lifecycle-reset')
    counters.rendererLifecycleResetCount++
  }
  holders.setLifecycleCallbacks({
    onLifecycleReset(slot) {
      recordReset()
      slot.dispatcherReady = false
      watch(slot)
    },
    onGateReset() {},
    onDestroyed: (slot) => holders.removeSlot(slot)
  })
  setActivePtyWindowHolderBridges({
    resolveHolderWindow: (id) => holders.resolveLiveWindow(id),
    clearHolder: (id) => holders.clearHolder(id),
    setDefaultWindow,
    dispose() {
      disposed = true
      inputQueue.clear()
      holders.dispose()
    },
    movePtyToWindow: createPtyWindowMoveHandler(holders, inputQueue, watch, drain)
  })

  return {
    holders,
    inputQueue,
    get disposed() {
      return disposed
    },
    setDefaultWindow,
    markReady(sender: Parameters<typeof holders.resolveSlotForSender>[0]) {
      const slot = holders.resolveSlotForSender(sender)
      if (slot) {
        if (slot.dispatcherReady) {
          slot.documentGeneration++
          recordReset()
        }
        clearDispatcherReadyWatchdogForSlot(slot)
        slot.dispatcherReady = true
      }
    },
    adopt(live: PtyIpcSession) {
      session = live
      Object.assign(live, counters)
    }
  }
}
