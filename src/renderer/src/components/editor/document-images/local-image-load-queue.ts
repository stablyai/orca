const MAX_CONCURRENT_LOCAL_IMAGE_LOADS = 6
// Why: IPC and remote reads carry no deadline here; one that never settles must not hold its slot
// forever, or six of them would stall every local image in the app.
const LOAD_SLOT_TIMEOUT_MS = 30_000

/** Starts a queued read; null when it was skipped or failed to start, so it takes no slot. */
type QueuedLoadStart = () => Promise<unknown> | null

let activeLoads = 0
const pendingLoads: QueuedLoadStart[] = []

function holdSlotUntilSettled(running: Promise<unknown>): void {
  activeLoads += 1
  let held = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const release = (): void => {
    if (!held) {
      return
    }
    held = false
    clearTimeout(timer)
    activeLoads -= 1
    drainQueue()
  }
  timer = setTimeout(release, LOAD_SLOT_TIMEOUT_MS)
  void running.then(release, release)
}

function drainQueue(): void {
  while (activeLoads < MAX_CONCURRENT_LOCAL_IMAGE_LOADS && pendingLoads.length > 0) {
    const running = pendingLoads.shift()?.()
    if (running) {
      holdSlotUntilSettled(running)
    }
  }
}

/** Bounds concurrent local image IPC reads and skips queued work superseded by cache invalidation. */
export function enqueueLocalImageLoad<T>(
  run: () => Promise<T>,
  isSuperseded: () => boolean
): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    pendingLoads.push(() => {
      if (isSuperseded()) {
        resolve(null)
        return null
      }
      try {
        const running = run()
        running.then(resolve, reject)
        return running
      } catch (error) {
        // Why: a read that throws before returning its promise must not leak a slot.
        reject(error)
        return null
      }
    })
    drainQueue()
  })
}
