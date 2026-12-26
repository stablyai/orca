import type { ComputerBatchStepEvent } from '#shared/computer/computer-batch-types'

type Listener = (event: ComputerBatchStepEvent) => void

const listeners = new Set<Listener>()

/** Step events from the sidecar, for whatever shows a running batch to the user. */
export function onComputerBatchStep(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** True when the sidecar message was a step event, which has no pending request to settle. */
export function forwardComputerBatchStep(message: unknown): boolean {
  if (!message || typeof message !== 'object' || !('computerBatchStep' in message)) {
    return false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only Orca's own sidecar sends this message, built by the batch executor.
  const event = message.computerBatchStep as ComputerBatchStepEvent
  for (const listener of listeners) {
    listener(event)
  }
  return true
}
