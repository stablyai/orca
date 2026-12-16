/** The payload an IPC `on*` subscription hands its listener. */
export type IpcEventPayload<TSubscribe> =
  NonNullable<TSubscribe> extends (listener: (payload: infer P) => void) => unknown ? P : never

export type LazyEventBridge<TModule> = {
  /** Wrap a handler; calls before the module loads queue in arrival order across every bound handler. */
  readonly bind: <TArgs extends unknown[]>(
    run: (module: TModule, ...args: TArgs) => void
  ) => (...args: TArgs) => void
  /** Drop queued events and ignore later ones, including any import still in flight. */
  readonly dispose: () => void
}

/**
 * Keeps heavy IPC handlers out of the boot graph: callers subscribe synchronously with bound
 * handlers, and the handler module is imported on the first event.
 */
export function createLazyEventBridge<TModule>(
  load: () => Promise<TModule>
): LazyEventBridge<TModule> {
  let loaded: { readonly module: TModule } | null = null
  let loading = false
  let disposed = false
  const queue: ((module: TModule) => void)[] = []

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
    if (loading) {
      return
    }
    loading = true
    load().then(
      (module) => {
        if (disposed) {
          return
        }
        loaded = { module }
        drain(module)
      },
      (error: unknown) => {
        // Queued events stay queued; the next event retries the import and drains them first.
        loading = false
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
    dispose: () => {
      disposed = true
      queue.length = 0
    }
  }
}
