import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../../src/shared/collections/listener-set'

// How many "Show more workers" steps each chat in the host list took; kept while the app runs, like the desktop's.
let steps: Readonly<Record<string, number>> = {}
const listeners = createListenerSet()

const readSteps = (): Readonly<Record<string, number>> => steps

/** Sets one chat's steps, keyed by `botChatFoldKey`; 0 shows the first page again. */
export function setBotChatSteps(key: string, next: number): void {
  if ((steps[key] ?? 0) === Math.max(next, 0)) {
    return
  }
  const { [key]: _dropped, ...rest } = steps
  steps = next > 0 ? { ...rest, [key]: next } : rest
  listeners.notify()
}

export function useBotChatSteps(): Readonly<Record<string, number>> {
  return useSyncExternalStore(listeners.subscribe, readSteps, readSteps)
}
