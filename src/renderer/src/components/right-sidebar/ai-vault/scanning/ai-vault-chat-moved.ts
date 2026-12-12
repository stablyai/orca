import { useEffect } from 'react'

const movedListeners = new Set<() => void>()

/** Tells open Session History panels that a chat now lives under another project. */
export function notifyAiVaultChatMoved(): void {
  for (const listener of movedListeners) {
    listener()
  }
}

/** A moved chat leaves its old group, so the list re-reads at once. */
export function useAiVaultRefreshOnChatMoved(
  refresh: (options: { force: boolean }) => Promise<void>
): void {
  useEffect(() => {
    const listener = (): void => void refresh({ force: true })
    movedListeners.add(listener)
    return () => void movedListeners.delete(listener)
  }, [refresh])
}
