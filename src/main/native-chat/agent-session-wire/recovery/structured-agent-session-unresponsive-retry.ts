import type { UsageLimitContinueDeps } from './structured-agent-session-usage-limit-continue-deps'

/** Tries a few times, one minute apart, before the chat is left to wait out its limit as before. */
export const FALLBACK_MAX_ATTEMPTS = 3
export const FALLBACK_RETRY_MS = 60_000

/** Moves an unresponsive chat again a minute later. A retry whose read fails tries again, up to
 *  the attempt limit in a row, so a transient failure never leaves the chat without a retry.
 *  `current` turns false once the runner is cleared, so a late failure never installs one. */
export function scheduleUnresponsiveRetry(
  args: {
    retries: Map<string, ReturnType<typeof setTimeout>>
    id: string
    move: () => Promise<unknown>
    current: () => boolean
    /** Told once no further retry of the chat waits. */
    ended: () => void
    logger: UsageLimitContinueDeps['host']['logger']
  },
  failures = 0
): void {
  const { retries, id, move, current, ended, logger } = args
  const timer = setTimeout(() => {
    void move()
      .catch((error: unknown) => {
        logger.warn('retrying an unresponsive chat move failed', {
          scope: 'usage-limit-fallback',
          sessionId: id,
          error
        })
        if (current() && !retries.has(id) && failures + 1 < FALLBACK_MAX_ATTEMPTS) {
          scheduleUnresponsiveRetry(args, failures + 1)
        }
      })
      .then(() => {
        if (current() && !retries.has(id)) {
          ended()
        }
      })
  }, FALLBACK_RETRY_MS)
  timer.unref?.()
  retries.set(id, timer)
}
