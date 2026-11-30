import { useLayoutEffect } from 'react'

const listeners = new Set<() => void>()

/** Every native Modal covers the whole screen, a chat's composer and the Cancel in it included. */
export function useAnnounceModalShown(shown: boolean): void {
  // Before paint, so a timer due in the same frame never fires under a covered screen.
  useLayoutEffect(() => {
    if (!shown) {
      return
    }
    for (const listener of listeners) {
      listener()
    }
  }, [shown])
}

export function subscribeModalShown(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
