import module from 'node:module'

const STARTUP_LOADS_SETTLED_MS = 30_000

/** Node retains the compile cache files it has read until the cache is flushed. */
export function scheduleCompileCacheRelease({
  afterStartup,
  signal
}: {
  afterStartup?: (schedule: () => void) => void
  signal?: AbortSignal
} = {}): void {
  if (!module.getCompileCacheDir()) {
    return
  }
  const schedule = (): void => {
    setTimeout(() => {
      if (signal?.aborted) {
        return
      }
      try {
        module.flushCompileCache()
      } catch (error) {
        console.warn('[compile-cache] could not release the loaded cache:', error)
      }
    }, STARTUP_LOADS_SETTLED_MS).unref()
  }
  if (afterStartup) {
    afterStartup(schedule)
  } else {
    schedule()
  }
}
