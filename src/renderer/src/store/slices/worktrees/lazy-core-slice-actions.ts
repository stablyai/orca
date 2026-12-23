/**
 * Keeps already-async store actions off the boot graph until first use. Create one per store
 * instance so test store resets never share a loaded factory. `onLoadFailure` settles an action
 * whose callers rely on it never rejecting when its chunk fails to load.
 */
export function createLazyActionGroup<T>(
  load: () => Promise<T>
): <A extends unknown[], R>(
  pick: (actions: T) => (...args: A) => Promise<R>,
  onLoadFailure?: (error: unknown) => R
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
      loading ??= load().then(
        (actions) => (loaded = actions),
        (error: unknown) => {
          // A transient chunk-load failure must not poison later calls.
          loading = null
          throw error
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
            return onLoadFailure(error)
          }
          throw error
        }
      )
    }
}
