import { useSyncExternalStore } from 'react'

// The status bar's CLI update list and the corner card show the same rows; one at a time.
let open = false
const listeners = new Set<() => void>()

export function setAgentCliUpdatePopoverOpen(next: boolean): void {
  if (open === next) {
    return
  }
  open = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useAgentCliUpdatePopoverOpen(): boolean {
  return useSyncExternalStore(subscribe, () => open)
}
