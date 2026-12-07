const MAX_CONCURRENT_LOCAL_IMAGE_LOADS = 6

type QueuedLoad = {
  run: () => Promise<unknown>
  isSuperseded: () => boolean
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

let activeLoads = 0
const pendingLoads: QueuedLoad[] = []

function drainQueue(): void {
  while (activeLoads < MAX_CONCURRENT_LOCAL_IMAGE_LOADS && pendingLoads.length > 0) {
    const next = pendingLoads.shift()
    if (!next) {
      break
    }
    if (next.isSuperseded()) {
      next.resolve(null)
      continue
    }
    activeLoads += 1
    next
      .run()
      .then(next.resolve, next.reject)
      .finally(() => {
        activeLoads -= 1
        drainQueue()
      })
  }
}

/** Bounds concurrent local image IPC reads and skips queued work superseded by cache invalidation. */
export function enqueueLocalImageLoad<T>(
  run: () => Promise<T>,
  isSuperseded: () => boolean
): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    pendingLoads.push({
      run,
      isSuperseded,
      resolve: resolve as (value: unknown) => void,
      reject
    })
    drainQueue()
  })
}
