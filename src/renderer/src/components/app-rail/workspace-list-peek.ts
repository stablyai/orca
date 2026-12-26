import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../shared/collections/listener-set'

let peeking = false
const listeners = createListenerSet()

/** Set by the left column, so a board opened while the auto-hidden list is away leaves no gap for it. */
export function setWorkspaceListPeeking(next: boolean): void {
  if (next !== peeking) {
    peeking = next
    listeners.notify()
  }
}

const getPeeking = (): boolean => peeking

export function useWorkspaceListPeeking(): boolean {
  return useSyncExternalStore(listeners.subscribe, getPeeking, getPeeking)
}
