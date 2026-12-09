import { useCallback, useSyncExternalStore } from 'react'

export type ComputerUsePreviewPlacement = {
  position: { x: number; y: number }
  open: boolean
}

// Renderer memory only: a chat's preview stays where it was across tab switches, never across restarts.
const MAX_REMEMBERED_CHATS = 32
const placements = new Map<string, ComputerUsePreviewPlacement>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function remember(sessionId: string, placement: ComputerUsePreviewPlacement): void {
  placements.delete(sessionId)
  placements.set(sessionId, placement)
  for (const oldest of placements.keys()) {
    if (placements.size <= MAX_REMEMBERED_CHATS) {
      break
    }
    placements.delete(oldest)
  }
  for (const listener of listeners) {
    listener()
  }
}

/** Where this chat's preview sits and whether it is open. */
export function useComputerUsePreviewPlacement(
  sessionId: string
): [ComputerUsePreviewPlacement | null, (placement: ComputerUsePreviewPlacement) => void] {
  const placement = useSyncExternalStore(subscribe, () => placements.get(sessionId) ?? null)
  const place = useCallback(
    (next: ComputerUsePreviewPlacement) => remember(sessionId, next),
    [sessionId]
  )
  return [placement, place]
}
