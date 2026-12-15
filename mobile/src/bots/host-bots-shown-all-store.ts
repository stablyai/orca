import { useSyncExternalStore } from 'react'

// The hosts whose Bots list shows every bot past "Show more"; kept while the app runs.
let shownAll: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Shows, or caps again, one host's Bots list. */
export function setHostBotsShownAll(hostId: string, all: boolean): void {
  if (shownAll.has(hostId) === all) {
    return
  }
  const next = new Set(shownAll)
  if (all) {
    next.add(hostId)
  } else {
    next.delete(hostId)
  }
  shownAll = next
  listeners.forEach((listener) => listener())
}

export function useHostBotsShownAll(hostId: string | undefined): boolean {
  const read = () => (hostId ? shownAll.has(hostId) : false)
  return useSyncExternalStore(subscribe, read, read)
}
