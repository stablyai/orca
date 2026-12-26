import { isLazyChunkLoadError, loadChunkWithRetry } from '@/app-shell/startup/lazy-with-retry'

/**
 * Keeps already-async store actions off the boot graph until first use. Create one per store
 * instance so test store resets never share a loaded factory. `onLoadFailure` settles an action
 * whose callers rely on it never rejecting when its chunk still fails to load after retries.
 */
export function createLazyActionGroup<T>(
  load: () => Promise<T>,
  reloadKey = 'lazy-action-group'
): <A extends unknown[], R>(
  pick: (actions: T) => (...args: A) => Promise<R>,
  onLoadFailure?: (error: unknown, args: NoInfer<A>) => NoInfer<R>
) => (...args: A) => Promise<R> {
  let loaded: T | null = null
  let loading: Promise<T> | null = null
  let queued = 0
  let replaying = 0
  return (pick, onLoadFailure) =>
    (...args) => {
      // Warm calls (and calls nested inside a replayed one) run synchronously like the eager action;
      // others wait behind queued cold calls so call order holds.
      if (loaded && (queued === 0 || replaying > 0)) {
        return pick(loaded)(...args)
      }
      queued += 1
      // No reload recovery: it would discard the very action the user is waiting on.
      loading ??= loadChunkWithRetry(load, { reloadKey, canRecover: () => false }).then(
        (actions) => (loaded = actions),
        (error: unknown) => {
          // A transient chunk-load failure must not poison later calls.
          loading = null
          // The contained error only says recovery was skipped; callers show the browser's reason.
          throw isLazyChunkLoadError(error) ? error.cause : error
        }
      )
      return loading.then(
        (actions) => {
          queued -= 1
          replaying += 1
          try {
            return pick(actions)(...args)
          } finally {
            replaying -= 1
          }
        },
        (error: unknown) => {
          queued -= 1
          if (onLoadFailure) {
            return onLoadFailure(error, args)
          }
          throw error
        }
      )
    }
}
