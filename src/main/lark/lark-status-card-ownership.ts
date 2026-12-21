import { pairKey } from './lark-state-codec'
import type { LarkStateStore } from './lark-state-store'
const updatesInFlight = new WeakMap<LarkStateStore, Map<string, number>>()
export function isStatusCardUpdating(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): boolean {
  return (updatesInFlight.get(stateStore)?.get(pairKey(appId, messageId)) ?? 0) > 0
}

/** Acquires refcounted final-update ownership for a card so concurrent recalls cannot delete it. */
export function acquireStatusCardUpdate(
  stateStore: LarkStateStore,
  appId: string,
  messageId: string
): () => void {
  let counts = updatesInFlight.get(stateStore)
  if (!counts) {
    counts = new Map<string, number>()
    updatesInFlight.set(stateStore, counts)
  }
  const key = pairKey(appId, messageId)
  counts.set(key, (counts.get(key) ?? 0) + 1)
  let released = false
  return () => {
    if (released) {
      return
    }
    released = true
    const next = (counts.get(key) ?? 1) - 1
    if (next <= 0) {
      counts.delete(key)
    } else {
      counts.set(key, next)
    }
  }
}
