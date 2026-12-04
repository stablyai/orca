// A reader nothing shows (the rail's pruner) has no Retry to offer when its read fails, so it tries again by
// itself, a few times, further apart each time, then waits for the next items notice or reconnect, which read again
// anyway. Until a read lands its answer stays "not known yet", so the dot stays lit rather than going out wrongly.
import { useEffect, useEffectEvent, useState } from 'react'

/** After the first, second and third failure in a row; then no more until a read lands. */
export const ACTIVITY_INBOX_READ_RETRY_MS: readonly number[] = [5_000, 30_000, 120_000]

export type BoundedReadRetry = {
  /** A read failed: the next try is scheduled, if any is left. */
  failed: () => void
  /** A read landed: the count starts over. */
  landed: () => void
  dispose: () => void
}

export function createBoundedReadRetry(
  retry: () => void,
  delays: readonly number[] = ACTIVITY_INBOX_READ_RETRY_MS
): BoundedReadRetry {
  let failures = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  return {
    failed: () => {
      const delay = delays[failures]
      if (timer !== null || delay === undefined) {
        return
      }
      failures += 1
      timer = setTimeout(() => {
        timer = null
        retry()
      }, delay)
    },
    landed: () => {
      failures = 0
      cancel()
    },
    dispose: cancel
  }
}

/** `createBoundedReadRetry` over a reader's read state, while `enabled`. */
export function useBoundedReadRetry(
  enabled: boolean,
  failed: boolean,
  current: boolean,
  retry: () => void
): void {
  const onRetry = useEffectEvent(retry)
  const [scheduler, setScheduler] = useState<BoundedReadRetry | null>(null)
  useEffect(() => {
    const next = createBoundedReadRetry(() => onRetry())
    setScheduler(next)
    return () => next.dispose()
  }, [])
  useEffect(() => {
    if (!scheduler) {
      return
    }
    if (!enabled) {
      // Not reading now: an armed try is dropped, and the count starts over when it reads again.
      scheduler.landed()
      return
    }
    if (failed) {
      scheduler.failed()
    } else if (current) {
      scheduler.landed()
    }
  }, [enabled, failed, current, scheduler])
}
