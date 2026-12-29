import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

type Listener = (target: RuntimeClientTarget) => void
const listeners = new Set<Listener>()

export function emitAgentInventoryRefreshed(target: RuntimeClientTarget): void {
  listeners.forEach((listener) => listener(target))
}

export function subscribeAgentInventoryRefreshed(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
