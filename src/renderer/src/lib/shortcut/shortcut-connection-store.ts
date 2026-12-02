import { useSyncExternalStore } from 'react'

/** null until the first read answers; a failed read stays null so nothing claims a state it doesn't know. */
let connected: boolean | null = null
let requested = false
const listeners = new Set<() => void>()

function publish(next: boolean | null): void {
  connected = next
  for (const listener of listeners) {
    listener()
  }
}

export function refreshShortcutConnection(): void {
  requested = true
  window.api.shortcut.status().then(
    (status) => publish(status.connected),
    () => publish(null)
  )
}

export function setShortcutConnected(next: boolean): void {
  requested = true
  publish(next)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!requested) {
    refreshShortcutConnection()
  }
  return () => listeners.delete(listener)
}

export function useShortcutConnected(): boolean | null {
  return useSyncExternalStore(subscribe, () => connected)
}
