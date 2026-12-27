export const FEED_REFRESH_TIMEOUT_MS = 8_000

/**
 * Race a pull-to-refresh task against a fixed timeout so a stalled connection
 * cannot leave the RefreshControl spinner active indefinitely.
 *
 * Always swallows rejections from `task` (both before and after timeout) and
 * clears the timeout timer as soon as the race finishes.
 */
export async function withRefreshTimeout<T>(
  task: Promise<T>,
  timeoutMs: number = FEED_REFRESH_TIMEOUT_MS
): Promise<'settled' | 'timed_out'> {
  // Attach a catch handler immediately so late rejections after timeout
  // never surface as unhandled promise rejections.
  const safeTask = task.catch(() => undefined)
  const effectiveTimeoutMs = Number.isFinite(timeoutMs)
    ? Math.max(0, timeoutMs)
    : FEED_REFRESH_TIMEOUT_MS

  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => {
      resolve('timed_out')
    }, effectiveTimeoutMs)
  })

  try {
    return await Promise.race([safeTask.then((): 'settled' => 'settled'), timeoutPromise])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}
