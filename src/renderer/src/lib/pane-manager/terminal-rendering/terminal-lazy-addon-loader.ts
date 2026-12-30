// Memoize lazy xterm addon imports, expose resolved constructors synchronously, and drain panes opened during loading.
type LazyAddonLoadHandlers = {
  /** Attach the panes that opened while the load was still in flight. */
  onLoaded: () => void
  /** Latch those panes so they retry at a recovery boundary, not every frame. */
  onFailed?: () => void
}

export type LazyXtermAddonLoader<TConstructor> = {
  setHandlers: (next: LazyAddonLoadHandlers) => void
  getConstructor: () => TConstructor | null
  prime: () => Promise<void>
  /** True once failed attempts reached the cap and no load is active. */
  isExhausted: () => boolean
  /** Notifies once when an in-flight load settles (after onLoaded/onFailed); returns unsubscribe so waiters can detach on timeout or disposal. */
  subscribeSettled: (listener: () => void) => () => void
  /** Recovery boundary: let a load that hit the attempt cap try again. */
  rearm: () => void
}

/** Bound retries for missing deploy/disk chunks without letting one transient failure disable the addon for the session. */
const DEFAULT_ATTEMPT_LIMIT = 3

export function createLazyXtermAddonLoader<TConstructor>(config: {
  /** Keep the `import()` specifier literal in the caller so the bundler still splits the chunk. */
  load: () => Promise<TConstructor>
  failureMessage: string
  attemptLimit?: number
}): LazyXtermAddonLoader<TConstructor> {
  const attemptLimit = config.attemptLimit ?? DEFAULT_ATTEMPT_LIMIT
  let constructor: TConstructor | null = null
  let load: Promise<void> | null = null
  let attempts = 0
  let handlers: LazyAddonLoadHandlers | null = null
  const settledListeners = new Set<() => void>()

  const notifySettled = (): void => {
    const listeners = Array.from(settledListeners)
    settledListeners.clear()
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        console.error('[terminal] lazy addon settlement listener failed:', error)
      }
    }
  }

  return {
    setHandlers: (next) => {
      handlers = next
    },
    getConstructor: () => constructor,
    isExhausted: () => !constructor && !load && attempts >= attemptLimit,
    subscribeSettled: (listener) => {
      settledListeners.add(listener)
      return () => {
        settledListeners.delete(listener)
      }
    },
    prime: () => {
      if (constructor || load) {
        return load ?? Promise.resolve()
      }
      if (attempts >= attemptLimit) {
        handlers?.onFailed?.()
        notifySettled()
        return Promise.resolve()
      }
      attempts += 1
      load = config.load().then(
        (resolved) => {
          constructor = resolved
          handlers?.onLoaded()
          notifySettled()
        },
        (error) => {
          // then(onOk, onError) fulfills even on failure; clear its memo so later attaches can retry within the cap.
          load = null
          handlers?.onFailed?.()
          console.warn(config.failureMessage, error)
          notifySettled()
        }
      )
      return load
    },
    rearm: () => {
      if (constructor || load) {
        return
      }
      load = null
      attempts = 0
    }
  }
}
