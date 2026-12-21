const POLL_MS = 100

/** Resolves true once `check` passes, false after `timeoutMs`; rejects when `signal` aborts. */
export function waitUntil(
  check: () => boolean,
  signal: AbortSignal,
  timeoutMs = Number.POSITIVE_INFINITY
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const startedAt = performance.now()
    const poll = (): void => {
      if (signal.aborted) {
        reject(signal.reason)
      } else if (check()) {
        resolve(true)
      } else if (performance.now() - startedAt >= timeoutMs) {
        resolve(false)
      } else {
        window.setTimeout(poll, POLL_MS)
      }
    }
    poll()
  })
}
