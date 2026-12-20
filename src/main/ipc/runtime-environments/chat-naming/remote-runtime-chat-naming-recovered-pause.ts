/** Publishes crash-recovered chat naming pause rows, then flushes them durably with bounded retries. */

const STARTUP_PUBLISH_RETRY_DELAYS_MS = [5_000, 30_000] as const

export type RecoveredPausePublisher = {
  publish: () => void
  /** A flush landed through some other path (push, reconcile, piggyback): stop retrying. */
  markFlushed: () => void
  cancel: () => void
}

/**
 * Serves crash-recovered pause rows synchronously, then flushes them durably with bounded
 * retries. Timers are cancelled on success or replacement, and every attempt revalidates
 * that this publisher is still current and still needed before flushing live state.
 */
export function createRecoveredPausePublisher(args: {
  isCurrent: () => boolean
  persist: () => Promise<void>
  serve: () => void
  warn: (error: unknown) => void
  delaysMs?: readonly number[]
}): RecoveredPausePublisher {
  const delays = args.delaysMs ?? STARTUP_PUBLISH_RETRY_DELAYS_MS
  let pending = true
  let disposed = false
  let timers: ReturnType<typeof setTimeout>[] = []
  const cancelTimers = (): void => {
    timers.forEach(clearTimeout)
    timers = []
  }
  const isStale = (): boolean => disposed || !pending || !args.isCurrent()
  const settle = (): void => {
    pending = false
    cancelTimers()
  }
  const attempt = (index: number): void => {
    if (isStale()) {
      return
    }
    void args
      .persist()
      .then(() => {
        if (!isStale()) {
          settle()
        }
      })
      .catch((error) => {
        args.warn(error)
        const delay = isStale() ? undefined : delays[index]
        if (delay !== undefined) {
          timers.push(setTimeout(() => attempt(index + 1), delay))
        }
      })
  }
  return {
    publish: () => {
      if (isStale()) {
        return
      }
      args.serve()
      attempt(0)
    },
    markFlushed: settle,
    cancel: () => {
      disposed = true
      cancelTimers()
    }
  }
}
