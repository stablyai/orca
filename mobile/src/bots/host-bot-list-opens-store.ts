import { useSyncExternalStore } from 'react'

/** The Paused bots section's key among a host's opens. */
export const HOST_BOTS_PAUSED_OPEN_KEY = 'bots-paused'

// What the phone's Bots list has opened, per paired host: bots (by fold key) and the Paused section.
// Everything starts folded on a phone; kept while the app runs.
const NONE: ReadonlySet<string> = new Set()
let opens: ReadonlyMap<string, ReadonlySet<string>> = new Map()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function toggleHostBotListOpen(hostId: string, key: string): void {
  const next = new Set(opens.get(hostId))
  if (!next.delete(key)) {
    next.add(key)
  }
  opens = new Map(opens).set(hostId, next)
  listeners.forEach((listener) => listener())
}

export function useHostBotListOpens(hostId: string | undefined): ReadonlySet<string> {
  const read = () => (hostId ? (opens.get(hostId) ?? NONE) : NONE)
  return useSyncExternalStore(subscribe, read, read)
}
