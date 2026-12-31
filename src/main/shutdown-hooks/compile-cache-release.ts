import module from 'node:module'

const STARTUP_LOADS_SETTLED_MS = 10_000

let activeSignal: AbortSignal | undefined
let pendingLazyFlush: ReturnType<typeof setTimeout> | null = null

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

/** Re-flushes Node's compile cache after heavy post-startup lazy chunks finish loading. */
export function scheduleLazyCompileCacheRelease(): void {
  if (!module.getCompileCacheDir() || activeSignal?.aborted) {
    return
  }
  if (pendingLazyFlush) {
    clearTimeout(pendingLazyFlush)
  }
  pendingLazyFlush = setTimeout(() => {
    pendingLazyFlush = null
    flushLoadedCompileCache(activeSignal)
  }, STARTUP_LOADS_SETTLED_MS)
  pendingLazyFlush.unref()
}
