import { useEffect, useRef } from 'react'

const movedListeners = new Set<() => void>()

/** Tells open Session History panels that a chat now lives under another project. */
export function notifyAiVaultChatMoved(): void {
  for (const listener of movedListeners) {
    listener()
  }
}

/** A moved chat leaves its old group, so the list (or the active search) re-reads at once. */
export function useAiVaultRefreshOnChatMoved(reread: () => void): void {
  const latest = useRef(reread)
  useEffect(() => {
    latest.current = reread
  })
  useEffect(() => {
    const listener = (): void => latest.current()
    movedListeners.add(listener)
    return () => void movedListeners.delete(listener)
  }, [])
}
