import type { PtyInputQueue } from '../input-queue'
import type { PtyIpcSession } from '../session'
import {
  settleHeldPtyInput,
  type MainHeldPtyInputSegment,
  type HeldInputRefusedNotice,
  type PtyWindowDeliverySlot,
  type PtyWindowHolderRegistry
} from './pty-window-holder'

export type DrainHeldInput = (
  id: string,
  held: readonly MainHeldPtyInputSegment[],
  previous: PtyWindowDeliverySlot | null,
  next: PtyWindowDeliverySlot | null,
  refused?: (notice: HeldInputRefusedNotice) => void
) => void | Promise<void>

export function createPtyWindowMoveHandler(
  holders: PtyWindowHolderRegistry,
  inputQueue: PtyInputQueue,
  watch: (slot: PtyWindowDeliverySlot) => void,
  drain: DrainHeldInput,
  detach?: (
    id: string,
    previous: PtyWindowDeliverySlot | null,
    next: PtyWindowDeliverySlot | null
  ) => void
): PtyIpcSession['movePtyToWindow'] {
  return (id, window, options) => {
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
    const next = holders.resolveLiveSlot(id)
    detach?.(id, previous, next)
    const held = options?.heldInput
    if (held?.length) {
      void inputQueue.run(
        id,
        () => drain(id, held, previous, next, options?.onHeldInputRefused),
        () => settleHeldPtyInput(held, false)
      )
    }
    return true
  }
}
