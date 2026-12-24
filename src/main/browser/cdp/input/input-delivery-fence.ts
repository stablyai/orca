import { AsyncLocalStorage } from 'node:async_hooks'

export type FencedHeldInput = {
  method: string
  params: Record<string, unknown>
  releaseButton?: string
}

type InputDeliveryFence = {
  assertAllowed: () => void
  held?: Map<string, FencedHeldInput>
}

// Input is prepared across awaits and some of it skips CDP, so revocation is checked at delivery.
const fence = new AsyncLocalStorage<InputDeliveryFence>()

export function runWithInputDeliveryFence<T>(
  assertAllowed: () => void,
  run: () => T,
  held?: Map<string, FencedHeldInput>
): T {
  return fence.run({ assertAllowed, held }, run)
}

/** Whether this input runs for a caller that may not reach every frame of the page. */
export function hasInputDeliveryFence(): boolean {
  return fence.getStore() !== undefined
}

export function readInputDeliveryFenceHeldMap(): Map<string, FencedHeldInput> | undefined {
  return fence.getStore()?.held
}

/** Call right before input reaches the page without going through the command sender. */
export function assertInputDeliveryAllowed(): void {
  fence.getStore()?.assertAllowed()
}
