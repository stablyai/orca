import { useSyncExternalStore } from 'react'

// Client message ids the provider confirmed it holds. Memory only: a lost receipt keeps "Sending…".
const MAX_RECEIPTS = 64
let received: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

export function noteStructuredAgentSessionProviderReceived(clientMessageId: string): void {
  if (received.has(clientMessageId)) {
    return
  }
  const next = [...received, clientMessageId]
  received = new Set(next.slice(-MAX_RECEIPTS))
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useStructuredAgentSessionProviderReceipts(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, () => received)
}
