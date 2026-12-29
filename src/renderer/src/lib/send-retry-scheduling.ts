// Timing for queued sends to several hosts: one timer that fires by the earliest deadline asked of it, and a
// backoff kept per host so one unreachable host never delays another's sends.

const RETRY_MIN_MS = 1_000
const RETRY_MAX_MS = 60_000

/** Runs `run` by the earliest deadline asked for; an earlier request replaces a later timer. */
export function createDeadlineTimer(run: () => void): {
  scheduleBy: (at: number) => void
  cancel: () => void
} {
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerAt = 0
  return {
    scheduleBy(at) {
      if (timer !== null && timerAt <= at) {
        return
      }
      if (timer !== null) {
        clearTimeout(timer)
      }
      timerAt = at
      timer = setTimeout(
        () => {
          timer = null
          run()
        },
        Math.max(0, at - Date.now())
      )
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }
  }
}

/** Doubling backoff per host, from 1s to 60s, reset by a success. */
export function createHostRetryBackoff(): {
  /** Records a failure; returns when the host may be tried again. */
  fail: (host: string) => number
  succeed: (host: string) => void
  /** When the host may next be tried; 0 when it isn't backing off. */
  dueAt: (host: string) => number
  clear: () => void
} {
  const byHost = new Map<string, { delayMs: number; at: number }>()
  return {
    fail(host) {
      const delayMs = Math.min(
        RETRY_MAX_MS,
        Math.max(RETRY_MIN_MS, (byHost.get(host)?.delayMs ?? 0) * 2)
      )
      const at = Date.now() + delayMs
      byHost.set(host, { delayMs, at })
      return at
    },
    succeed: (host) => byHost.delete(host),
    dueAt: (host) => byHost.get(host)?.at ?? 0,
    clear: () => byHost.clear()
  }
}
