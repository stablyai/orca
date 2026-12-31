import { useSyncExternalStore } from 'react'

// Per device: cosmetic, so it is neither synced nor a setting. Every chat's panel shares it.
const STORAGE_KEY = 'orca.nativeChat.modPaneWidth'

function load(): number | null {
  try {
    const stored = Number(window.localStorage.getItem(STORAGE_KEY))
    return Number.isFinite(stored) && stored > 0 ? stored : null
  } catch {
    return null
  }
}

let width: number | null | undefined
const listeners = new Set<() => void>()

const read = (): number | null => (width === undefined ? (width = load()) : width)

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Null puts the panel back to its own width. */
export function setModPaneWidth(next: number | null): void {
  width = next
  try {
    if (next === null) {
      window.localStorage.removeItem(STORAGE_KEY)
    } else {
      window.localStorage.setItem(STORAGE_KEY, String(next))
    }
  } catch {
    // Storage may be off: the width then lasts until the window closes.
  }
  listeners.forEach((listener) => listener())
}

export function useModPaneWidth(): number | null {
  return useSyncExternalStore(subscribe, read)
}
