import type { PtyInputQueue } from '../input-queue'
import type { PtyIpcSession } from '../session'
import {
  settleHeldPtyInput,
  type MovePtyToWindowOptions,
  type PtyWindowDeliverySlot,
  type PtyWindowHolderRegistry
} from './pty-window-holder'

export type CompletePtyWindowMove = (
  id: string,
  previous: PtyWindowDeliverySlot | null,
  next: PtyWindowDeliverySlot | null,
  options?: MovePtyToWindowOptions
) => void | Promise<void>

export function createPtyWindowMoveHandler(
  holders: PtyWindowHolderRegistry,
  inputQueue: PtyInputQueue,
  watch: (slot: PtyWindowDeliverySlot) => void,
  complete: CompletePtyWindowMove,
  isIdle?: () => boolean
): PtyIpcSession['movePtyToWindow'] {
  return (id, window, options) => {
    // Ownership commits synchronously for rollback and sender checks. Detach and input follow earlier writes.
    const previous = holders.resolveSlot(id)
    const moved = holders.movePty(id, window, (_id, _previous, next) => {
      if (!next.dispatcherReady && !next.dispatcherReadyWatchdogTimer) {
        watch(next)
      }
    })
    if (!moved) {
      if (!id || window !== null || !options?.allowUnheldFallback || holders.getDefaultWindow()) {
        return false
      }
      holders.clearHolder(id)
    }
    if (options?.heldInput?.length || !isIdle?.()) {
      const next = holders.resolveLiveSlot(id)
      void inputQueue.run(
        id,
        () => complete(id, previous, next, options),
        () => settleHeldPtyInput(options?.heldInput, false)
      )
    }
    return true
  }
}
