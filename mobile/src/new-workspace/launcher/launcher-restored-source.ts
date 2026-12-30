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

// Launchers whose open form holds a name, issue or branch, none of which reach the saved draft.
const inUse = new Set<string>()

export function holdLauncherSource(key: string): () => void {
  inUse.add(key)
  return () => void inUse.delete(key)
}

export const isLauncherSourceInUse = (key: string) => inUse.has(key)

/** Before the form unmounts, so a create that fails at once still has somewhere to go back to. */
export function closeLauncherSource(key: string): void {
  inUse.delete(key)
  forgetRestoredSource(key)
}

export const hasRestoredSource = (key: string) => restored.has(key)

export const useRestoredSource = (key: string) =>
  useSyncExternalStore(
    subscribe,
    useCallback(() => restored.get(key) ?? null, [key])
  )
