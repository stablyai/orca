import { useLayoutEffect, useSyncExternalStore } from 'react'

// Drawer windows (native Modals) on screen. iOS can't present one over a sibling, so a late one waits.
let presented = 0
const listeners = new Set<() => void>()

function setPresented(next: number): void {
  presented = next
  listeners.forEach((notify) => notify())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const readPresented = (): number => presented

/** Counts this component's Modal as on screen while `present`. */
export function useNativeDrawerModalPresence(present: boolean): void {
  useLayoutEffect(() => {
    if (!present) {
      return
    }
    setPresented(presented + 1)
    // Released a frame later: iOS can't dismiss one Modal and present another in the same beat.
    return () => {
      requestAnimationFrame(() => setPresented(presented - 1))
    }
  }, [present])
}

export function useNativeDrawerModalCount(): number {
  return useSyncExternalStore(subscribe, readPresented, readPresented)
}
