import { useLayoutEffect } from 'react'

const listeners = new Set<() => void>()

/** Every native Modal, and the session sidebar slid over its card, covers a chat's composer and its Cancel. */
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
