import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../../src/shared/collections/listener-set'

export type LiveInputCapture = ReturnType<typeof createLiveInputCapture>

// Held outside React state so a keystroke re-renders only the field that reads it, not the session.
export function createLiveInputCapture() {
  let text = ''
  const listeners = createListenerSet()
  return {
    get: () => text,
    set: (next: string) => {
      if (next === text) {
        return
      }
      text = next
      listeners.notify()
    },
    subscribe: listeners.subscribe
  }
}

export function useLiveInputCaptureText(capture: LiveInputCapture): string {
  return useSyncExternalStore(capture.subscribe, capture.get)
}
