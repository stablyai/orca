/** Install on inner creator API before create copies subscribe to bound hook; patching the hook misses React subscribers. Cost occurs only on subscribe/unsubscribe, never per state write. */

import { FIELD_KEYED_LISTENER_CENSUS_HOOK } from '../create-field-keyed-store'

type StoreListenerCensusApi<T> = {
  subscribe: (listener: (state: T, previousState: T) => void) => () => void
  [FIELD_KEYED_LISTENER_CENSUS_HOOK]?: (hook: (delta: 1 | -1) => void) => void
}

let liveListenerCount: number | null = null

export function readStoreListenerCount(): number | null {
  return liveListenerCount
}

/** Call once from inside the store's state creator, passing its `api` argument. */
export function installStoreListenerCensus<T>(api: StoreListenerCensusApi<T>): void {
  try {
    const originalSubscribe = api.subscribe
    if (typeof originalSubscribe !== 'function') {
      return
    }
    let live = 0
    liveListenerCount = 0
    const adjust = (delta: 1 | -1): void => {
      live += delta
      liveListenerCount = live
    }
    api[FIELD_KEYED_LISTENER_CENSUS_HOOK]?.(adjust)
    api.subscribe = (listener) => {
      adjust(1)
      const unsubscribe = originalSubscribe(listener)
      let released = false
      return () => {
        // Why: React can call the same cleanup twice; only the first release counts.
        if (!released) {
          released = true
          adjust(-1)
        }
        unsubscribe()
      }
    }
  } catch {
    liveListenerCount = null
  }
}
