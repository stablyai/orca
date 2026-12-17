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
  settleHeldPtyInput,
  type PtyWindowDeliverySlot
} from './pty-window-holder'
import type { PtyIpcSession, PtyRendererDelivery } from '../session'
import type { writeHeldInputAfterMove } from './pty-held-input-drain'

type Handlers = { writeHeldInputAfterMove: typeof writeHeldInputAfterMove }

// Window identity, readiness and ownership exist even when there is no terminal to deliver to.
export function installIdlePtyWindows(
  load: () => Promise<{ session: PtyIpcSession; handlers: Handlers }>,
  reportError: (error: unknown) => void
) {
  const holders = new PtyWindowHolderRegistry()
  const counters = { rendererLifecycleResetCount: 0, rendererDispatcherReadyForcedCount: 0 }
  let session: PtyIpcSession | undefined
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
    dispose: () => holders.dispose(),
    movePtyToWindow(id, window, options) {
      const previous = holders.resolveSlot(id)
      let moved = holders.movePty(id, window, (_id, _previous, next) => {
        if (!next.dispatcherReady && !next.dispatcherReadyWatchdogTimer) {
          watch(next)
        }
      })
      if (
        !moved &&
        id &&
        window === null &&
        options?.allowUnheldFallback &&
        !holders.getDefaultWindow()
      ) {
        holders.clearHolder(id)
        moved = true
      }
      const input = options?.heldInput
      if (moved && input?.length) {
        const next = holders.resolveLiveSlot(id)
        // The synchronous move already committed. Never overwrite a later move on import completion.
        void load()
          .then(({ handlers, session }) =>
            handlers.writeHeldInputAfterMove(
              session,
              id,
              input,
              previous,
              next,
              options?.onHeldInputRefused
            )
          )
          .catch((error) => {
            settleHeldPtyInput(input, false)
            reportError(error)
          })
      }
      return moved
    }
  })

  return {
    holders,
    setDefaultWindow,
    markReady(sender: Parameters<typeof holders.resolveSlotForSender>[0]) {
      const slot = holders.resolveSlotForSender(sender)
      if (slot) {
        if (slot.dispatcherReady) {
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
