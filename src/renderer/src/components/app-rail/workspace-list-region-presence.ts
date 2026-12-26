import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../shared/collections/listener-set'

let present = false
const listeners = createListenerSet()

/** Set by the list root's ref callback, so the rail never points aria-controls at a list that isn't there. */
export function setWorkspaceListRegionPresent(next: boolean): void {
  if (next === present) {
    return
  }
  present = next
  listeners.notify()
}

const getPresent = (): boolean => present

export function useWorkspaceListRegionPresent(): boolean {
  return useSyncExternalStore(listeners.subscribe, getPresent, getPresent)
}
