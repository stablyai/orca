import type { OrchestrationDb } from '../../db/orchestration-db'

// Counted, as two starts under one key can overlap; a restart empties it, so a lost start is not listed.
const sendsByKey = new WeakMap<OrchestrationDb, Map<string, number>>()

/** Lists a start this Orca is still sending or resending; call the returned function when it ends. */
export function trackRemoteStartSend(db: OrchestrationDb, requestKey: string): () => void {
  const sends = sendsByKey.get(db) ?? new Map<string, number>()
  sendsByKey.set(db, sends)
  sends.set(requestKey, (sends.get(requestKey) ?? 0) + 1)
  return () => {
    const left = (sends.get(requestKey) ?? 0) - 1
    if (left > 0) {
      sends.set(requestKey, left)
    } else {
      sends.delete(requestKey)
    }
  }
}

export function isRemoteStartBeingSent(db: OrchestrationDb, requestKey: string): boolean {
  return sendsByKey.get(db)?.has(requestKey) ?? false
}
