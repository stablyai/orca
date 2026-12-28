import { createListenerSet } from '../../../src/shared/collections/listener-set'

// Pairings by code that are under way. An opening by sign-in gives way to them.
let running = 0
const listeners = createListenerSet()

export const isScanRunning = (): boolean => running > 0
/** Told when one starts and when one ends. */
export const subscribeRunningScans = listeners.subscribe

export function trackScan(result: Promise<unknown>): void {
  const count = (change: number) => {
    running += change
    listeners.notify()
  }
  count(1)
  const end = () => count(-1)
  result.then(end, end)
}
