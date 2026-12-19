import { useSyncExternalStore } from 'react'

/** null until the first read answers; a failed read stays null so nothing claims a state it doesn't know. */
let connected: boolean | null = null
/** The last state a read or a save/remove actually reported; a failed read does not change it. */
let lastKnown: boolean | null = null
let requested = false
let readFailed = false
const listeners = new Set<() => void>()
const tokenChangeListeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

/** Fires when the saved token may now see different stories: saved, removed, or a status read that flipped a known state. */
export function onShortcutTokenChange(listener: () => void): () => void {
  tokenChangeListeners.add(listener)
  return () => tokenChangeListeners.delete(listener)
}

function notifyTokenChange(): void {
  for (const listener of tokenChangeListeners) {
    listener()
  }
}

function settle(next: boolean | null, tokenChanged: boolean): void {
  // The first answer (null to a state) is not a change; neither is a failed read between two equal answers.
  const flipped = next !== null && lastKnown !== null && next !== lastKnown
  if (next !== null) {
    lastKnown = next
  }
  readFailed = next === null
  connected = next
  if (tokenChanged || flipped) {
    notifyTokenChange()
  }
  emit()
}

export function refreshShortcutConnection(): void {
  requested = true
  readFailed = false
  emit()
  window.api.shortcut
    .status()
    .then((status) => settle(status.connected, false))
    .catch(() => settle(null, false))
}

/** The user saved or removed a token here, so anything cached under the old one is stale. */
export function setShortcutConnected(next: boolean): void {
  requested = true
  settle(next, true)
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

/** True when the last status read failed, as opposed to not having answered yet. */
export function isShortcutConnectionReadFailed(): boolean {
  return readFailed
}

export function useShortcutConnectionReadFailed(): boolean {
  return useSyncExternalStore(subscribe, isShortcutConnectionReadFailed)
}
