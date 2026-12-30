import { useCallback, useSyncExternalStore } from 'react'
import type { ComposerSourceState } from '../source-selection/use-composer-source-state'

// In memory, as the card that says the create failed is.
const restored = new Map<string, ComposerSourceState>()
const listeners = new Set<() => void>()

const changed = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Holds a failed create's name, issue and branch for the launcher's next opening. */
export function restoreLauncherSource(key: string, source: ComposerSourceState): void {
  restored.set(key, source)
  changed()
}

export function forgetRestoredSource(key: string): void {
  if (restored.delete(key)) {
    changed()
  }
}

export const hasRestoredSource = (key: string) => restored.has(key)

export const useRestoredSource = (key: string) =>
  useSyncExternalStore(
    subscribe,
    useCallback(() => restored.get(key) ?? null, [key])
  )
