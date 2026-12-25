import { createListenerSet } from '../../../../../shared/collections/listener-set'

// Whether the inbox is mounted: it prunes bot item marks itself, so the rail's pruner stands down meanwhile.
let openCount = 0
const listeners = createListenerSet()

/** Counts this inbox as open until the returned release runs. */
export function holdActivityInboxOpen(): () => void {
  openCount += 1
  listeners.notify()
  return () => {
    openCount -= 1
    listeners.notify()
  }
}

export const subscribeActivityInboxOpen = listeners.subscribe

export function readActivityInboxOpen(): boolean {
  return openCount > 0
}
