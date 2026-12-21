import { useSyncExternalStore } from 'react'

export const CLOSE_WORKSPACE_BOARD_EVENT = 'orca:close-workspace-board'

let open = false
const listeners = new Set<() => void>()

export function isWorkspaceBoardOpenState(): boolean {
  return open
}

/** Mirrors the sidebar's board panel state for controls outside it (the app rail's board button). */
export function setWorkspaceBoardOpenState(next: boolean): void {
  if (next === open) {
    return
  }
  open = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const getOpen = (): boolean => open

export function useWorkspaceBoardOpenState(): boolean {
  return useSyncExternalStore(subscribe, getOpen, getOpen)
}
