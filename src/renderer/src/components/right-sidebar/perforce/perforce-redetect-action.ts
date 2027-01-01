import { useSyncExternalStore } from 'react'

// Why: the activity-bar menus read the sidebar's redetect action here, so RightSidebar need not thread it.
let action: (() => void) | undefined
const listeners = new Set<() => void>()

/** Set only for folder projects not yet detected as Perforce. */
export function publishPerforceRedetectAction(next: (() => void) | undefined): void {
  if (action === next) {
    return
  }
  action = next
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function usePerforceRedetectAction(): (() => void) | undefined {
  return useSyncExternalStore(subscribe, () => action)
}
