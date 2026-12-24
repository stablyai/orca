import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'

// A blank tab made from + opens with its address field focused, once; revisiting it later doesn't.
// Marked when the create reply lands, which can be after the tab's pane has already mounted.
const MAX_AWAITING_FOCUS = 16
const awaitingFocus = new Set<string>()
const listeners = createListenerSet()

export function markNewBrowserTabForAddressFocus(browserPageId: string): void {
  awaitingFocus.delete(browserPageId)
  awaitingFocus.add(browserPageId)
  while (awaitingFocus.size > MAX_AWAITING_FOCUS) {
    const oldest = awaitingFocus.values().next().value
    if (oldest === undefined) {
      break
    }
    awaitingFocus.delete(oldest)
  }
  listeners.notify()
}

/** Whether this tab's address field still owes its first focus; `done` settles it. */
export function useNewBrowserTabAddressFocus(browserPageId: string | null | undefined): {
  pending: boolean
  done: () => void
} {
  const pending = useSyncExternalStore(
    listeners.subscribe,
    () => browserPageId != null && awaitingFocus.has(browserPageId)
  )
  return {
    pending,
    done: () => {
      if (browserPageId != null && awaitingFocus.delete(browserPageId)) {
        listeners.notify()
      }
    }
  }
}
