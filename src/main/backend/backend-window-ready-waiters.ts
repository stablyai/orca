export type BackendWindowReadyWaiters = {
  waitUntilReady(key: string, timeoutMs: number): Promise<boolean>
  cancelWaiters(key: string): void
  cancelAll(): void
}

/** Tracks pending backend window-readiness promises waiting for a layout subscription. */
export function createBackendWindowReadyWaiters(deps: {
  readonly isDisposed: () => boolean
  readonly isLive: (key: string) => boolean
  readonly hasLayoutSubscription: (key: string) => boolean
  readonly onLayoutSubscriptionReady: (listener: (key: string) => void) => () => void
}): BackendWindowReadyWaiters {
  const { isDisposed, isLive, hasLayoutSubscription, onLayoutSubscriptionReady } = deps
  const waiting = new Map<string, Set<(ready: boolean) => void>>()

  const cancelWaiters = (key: string): void => {
    const set = waiting.get(key)
    waiting.delete(key)
    set?.forEach((fn) => fn(false))
  }

  const waitUntilReady = (key: string, timeoutMs: number): Promise<boolean> => {
    if (isDisposed() || !isLive(key) || hasLayoutSubscription(key)) {
      return Promise.resolve(!isDisposed() && isLive(key))
    }
    return new Promise<boolean>((resolve) => {
      let done = false
      const finish = (ready: boolean): void => {
        if (!done) {
          done = true
          clearTimeout(timer)
          unsub()
          waiting.get(key)?.delete(finish)
          if (waiting.get(key)?.size === 0) {
            waiting.delete(key)
          }
          resolve(ready)
        }
      }
      const unsub = onLayoutSubscriptionReady((k) => k === key && finish(isLive(key)))
      const timer = setTimeout(() => finish(false), timeoutMs)
      timer.unref?.()
      const set = waiting.get(key) ?? new Set()
      set.add(finish)
      waiting.set(key, set)
      if (hasLayoutSubscription(key)) {
        finish(isLive(key))
      }
    })
  }

  return {
    waitUntilReady,
    cancelWaiters,
    cancelAll: () => Array.from(waiting.keys()).forEach(cancelWaiters)
  }
}
