import { useSyncExternalStore } from 'react'

/** What of a theme's sound this window plays; silent until the person turns it on. */
export type ModSoundMode = 'off' | 'all' | 'cues'

let mode: ModSoundMode = 'off'
const listeners = new Set<() => void>()

export function setModSoundMode(next: ModSoundMode): void {
  mode = next
  listeners.forEach((listener) => listener())
}

export function useModSoundMode(): ModSoundMode {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => mode
  )
}
