import module from 'node:module'

const STARTUP_LOADS_SETTLED_MS = 30_000

let activeSignal: AbortSignal | undefined
let lazyFlushScheduled = false

function flushLoadedCompileCache(signal?: AbortSignal): void {
  if (signal?.aborted) {
    return
  }
  try {
    module.flushCompileCache()
  } catch (error) {
    console.warn('[compile-cache] could not release the loaded cache:', error)
  }
}

/** Node retains the compile cache files it has read until the cache is flushed. */
export function scheduleCompileCacheRelease({
  afterStartup,
  signal
}: {
  afterStartup?: (schedule: () => void) => void
  signal?: AbortSignal
} = {}): void {
  activeSignal = signal
  if (!module.getCompileCacheDir()) {
    return
  }
  const schedule = (): void => {
    setTimeout(() => flushLoadedCompileCache(signal), STARTUP_LOADS_SETTLED_MS).unref()
  }
  if (afterStartup) {
    afterStartup(schedule)
  } else {
    schedule()
  }
}

/** Flushes once more after the agents chunk loads; later calls do nothing, so repeated host checks can't postpone it. */
export function scheduleLazyCompileCacheRelease(): void {
  if (lazyFlushScheduled || !module.getCompileCacheDir() || activeSignal?.aborted) {
    return
  }
  lazyFlushScheduled = true
  setTimeout(() => flushLoadedCompileCache(activeSignal), STARTUP_LOADS_SETTLED_MS).unref()
}
