import { useSyncExternalStore } from 'react'
import { createListenerSet } from '#shared/collections/listener-set'

let leaving = false
const listeners = createListenerSet()

export function setKeyboardLeaving(next: boolean): void {
  if (leaving !== next) {
    leaving = next
    listeners.notify()
  }
}

/** Back closed the keyboard, and the field keeps the focus a moment longer in case another opens. */
export function useKeyboardLeaving(): boolean {
  return useSyncExternalStore(listeners.subscribe, () => leaving)
}
