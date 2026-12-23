import { notifyRuntimeListeners } from '../../runtime/events/runtime-listener-delivery'

const listeners = new Set<() => void>()
let revision = 0

export function sessionHistoryDeletionRevision(): number {
  return revision
}

export function onSessionHistoryDeletion(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function notifySessionHistoryDeletion(): void {
  revision++
  notifyRuntimeListeners(listeners, (listener) => listener(), 'session-history-deletion')
}
