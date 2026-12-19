import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

/** The payload an IPC `on*` subscription hands its listener. */
export type IpcEventPayload<TSubscribe> =
  NonNullable<TSubscribe> extends (listener: (payload: infer P) => void) => unknown ? P : never

export type LazyEventBridge<TModule> = {
  /** Wrap a handler; calls before the module loads queue in arrival order across every bound handler. */
  readonly bind: <TArgs extends unknown[]>(
    run: (module: TModule, ...args: TArgs) => void
  ) => (...args: TArgs) => void
  /** Run a one-shot request main already handed over; survives dispose so a remount cannot lose it. */
  readonly runConsumed: (run: (module: TModule) => unknown) => void
  /** Drop queued events and ignore later ones, including any import still in flight. */
  readonly dispose: () => void
}

/**
 * Keeps heavy IPC handlers out of the boot graph: callers subscribe synchronously with bound
 * handlers, and the handler module is imported on the first event.
 */
export function createLazyEventBridge<TModule>(
  load: () => Promise<TModule>,
  reloadKey = 'lazy-event-bridge'
): LazyEventBridge<TModule> {
  let loaded: { readonly module: TModule } | null = null
  let loading: Promise<TModule> | null = null
  let awaitingDrain = false
  let disposed = false
  let oneShotsWaiting = 0
  const queue: ((module: TModule) => void)[] = []

  // Same retry and stale-chunk reload/restart recovery as lazy components.
  const loadModule = (): Promise<TModule> => {
    if (loaded) {
      return Promise.resolve(loaded.module)
    }
    loading ??= loadChunkWithRetry(load, {
      reloadKey,
      canRecover: () => !disposed || oneShotsWaiting > 0
    }).then(
      (module) => {
        loaded = { module }
        return module
      },
      (error: unknown) => {
        loading = null
        throw error
      }
    )
    return loading
  }

  const drain = (module: TModule): void => {
    while (queue.length > 0 && !disposed) {
      const deliver = queue.shift()!
      try {
        deliver(module)
      } catch (error) {
        console.error('[lazy-event-bridge] queued handler failed:', error)
      }
    }
  }

  const ensureLoading = (): void => {
    if (awaitingDrain) {
      return
    }
    awaitingDrain = true
    loadModule().then(
      (module) => {
        awaitingDrain = false
        if (!disposed) {
          drain(module)
        }
      },
      (error: unknown) => {
        awaitingDrain = false
        // Drop the batch: main may have timed these out, and a later retry must not replay them.
        queue.length = 0
        console.error('[lazy-event-bridge] failed to load handlers:', error)
      }
    )
  }

  return {
    bind:
      (run) =>
      (...args) => {
        if (disposed) {
          return
        }
        if (loaded && queue.length === 0) {
          run(loaded.module, ...args)
          return
        }
        queue.push((module) => run(module, ...args))
        ensureLoading()
      },
    runConsumed: (run) => {
      oneShotsWaiting += 1
      loadModule()
        .finally(() => {
          oneShotsWaiting -= 1
        })
        .then(run)
        .catch((error: unknown) => {
          console.error('[lazy-event-bridge] consumed request failed:', error)
        })
    },
    dispose: () => {
      disposed = true
      queue.length = 0
    }
  }
}
