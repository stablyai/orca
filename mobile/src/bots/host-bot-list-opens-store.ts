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

function setHostBotListOpen(hostId: string, key: string, open: boolean): void {
  const current = opens.get(hostId) ?? NONE
  if (current.has(key) === open) {
    return
  }
  const next = new Set(current)
  if (open) {
    next.add(key)
  } else {
    next.delete(key)
  }
  opens = new Map(opens).set(hostId, next)
  listeners.forEach((listener) => listener())
}

export function toggleHostBotListOpen(hostId: string, key: string): void {
  setHostBotListOpen(hostId, key, !opens.get(hostId)?.has(key))
}

export function openHostBotsPaused(hostId: string): void {
  setHostBotListOpen(hostId, HOST_BOTS_PAUSED_OPEN_KEY, true)
}

export function useHostBotListOpens(hostId: string | undefined): ReadonlySet<string> {
  const read = () => (hostId ? (opens.get(hostId) ?? NONE) : NONE)
  return useSyncExternalStore(subscribe, read, read)
}
