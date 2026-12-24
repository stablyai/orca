import { loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

/** The payload an IPC `on*` subscription hands its listener. */
export type IpcEventPayload<TSubscribe> =
  NonNullable<TSubscribe> extends (listener: (payload: infer P) => void) => unknown ? P : never

export type LazyEventBridge<TModule> = {
  /**
   * Wrap a handler; calls before the module loads queue in arrival order across every bound handler.
   * `onLoadFailed` runs for each call dropped because the module could not load.
   */
  readonly bind: <TArgs extends unknown[]>(
    run: (module: TModule, ...args: TArgs) => void,
    onLoadFailed?: (...args: NoInfer<TArgs>) => void
  ) => (...args: TArgs) => void
  /**
   * Run a one-shot event main will not send again, in order with bound events. It survives dispose
   * so a remount cannot lose it, and no reload is requested while it waits, since one would lose it.
   */
  readonly runConsumed: (run: (module: TModule) => unknown, onLoadFailed?: () => void) => void
  /** Load the module ahead of taking a request from main. Resolves to whether it loaded; never rejects. */
  readonly preload: () => Promise<boolean>
  /** Drop queued events and ignore later ones, including any import still in flight. */
  readonly dispose: () => void
}

type QueuedEvent<TModule> = {
  readonly run: (module: TModule) => unknown
  readonly onLoadFailed?: () => void
  readonly consumed: boolean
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
  let queue: QueuedEvent<TModule>[] = []

  // Same retry and stale-chunk reload/restart recovery as lazy components.
  const loadModule = (): Promise<TModule> => {
    if (loaded) {
      return Promise.resolve(loaded.module)
    }
    loading ??= loadChunkWithRetry(load, {
      reloadKey,
      canRecover: () => !disposed && !queue.some((event) => event.consumed)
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

  const deliver = ({ run }: QueuedEvent<TModule>, module: TModule): void => {
    const report = (error: unknown): void =>
      console.error('[lazy-event-bridge] queued handler failed:', error)
    try {
      Promise.resolve(run(module)).catch(report)
    } catch (error) {
      report(error)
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
        while (queue.length > 0) {
          deliver(queue.shift()!, module)
        }
      },
      (error: unknown) => {
        awaitingDrain = false
        console.error('[lazy-event-bridge] failed to load handlers:', error)
        // Drop the batch: main may have timed these out, and a later retry must not replay them.
        const dropped = queue
        queue = []
        for (const { onLoadFailed } of dropped) {
          onLoadFailed?.()
        }
      }
    )
  }

  return {
    bind:
      (run, onLoadFailed) =>
      (...args) => {
        if (disposed) {
          return
        }
        if (loaded && queue.length === 0) {
          run(loaded.module, ...args)
          return
        }
        queue.push({
          run: (module) => run(module, ...args),
          onLoadFailed: onLoadFailed && (() => onLoadFailed(...args)),
          consumed: false
        })
        ensureLoading()
      },
    runConsumed: (run, onLoadFailed) => {
      const event = { run, onLoadFailed, consumed: true }
      if (loaded && queue.length === 0) {
        deliver(event, loaded.module)
        return
      }
      queue.push(event)
      ensureLoading()
    },
    preload: () =>
      loadModule().then(
        () => true,
        () => false
      ),
    dispose: () => {
      disposed = true
      queue = queue.filter((event) => event.consumed)
    }
  }
}
