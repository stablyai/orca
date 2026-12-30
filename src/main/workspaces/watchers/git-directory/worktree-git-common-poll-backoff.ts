import { WORKTREE_STAT_RETRY_MS } from '../stat-worker/worktree-stat-client'

const MISSING_ROOT_MAX_INTERVAL_MS = 5 * 60_000
const MAX_RETRY_BACKOFF_MS = 60_000
const MAX_BACKOFF_EXPONENT = 5
// Allow 3 fast retries so worker-crash degradation (DEGRADED_CRASH_LIMIT = 3) completes promptly before backing off.
const FAST_RETRY_ATTEMPTS = 3

export function createGitCommonPollBackoff(pollIntervalMs: number) {
  let consecutiveFailures = 0
  let consecutiveMissingRootTicks = 0
  return {
    noteInitial(commonDirMissing?: boolean): void {
      if (commonDirMissing) {
        consecutiveMissingRootTicks = 1
      }
    },
    noteSuccess(commonDirMissing?: boolean): void {
      consecutiveFailures = 0
      consecutiveMissingRootTicks = commonDirMissing ? consecutiveMissingRootTicks + 1 : 0
    },
    nextRetryDelayMs(): number {
      consecutiveFailures += 1
      const baseDelay = Math.min(pollIntervalMs, WORKTREE_STAT_RETRY_MS)
      if (consecutiveFailures <= FAST_RETRY_ATTEMPTS) {
        return baseDelay
      }
      const maxDelay = Math.max(pollIntervalMs, MAX_RETRY_BACKOFF_MS)
      return Math.min(
        maxDelay,
        baseDelay * 2 ** Math.min(consecutiveFailures - FAST_RETRY_ATTEMPTS, MAX_BACKOFF_EXPONENT)
      )
    },
    cadenceMs(baseCadenceMs: number): number {
      if (consecutiveMissingRootTicks <= 0) {
        return baseCadenceMs
      }
      return Math.min(
        MISSING_ROOT_MAX_INTERVAL_MS,
        Math.max(
          baseCadenceMs,
          pollIntervalMs * 2 ** Math.min(consecutiveMissingRootTicks - 1, MAX_BACKOFF_EXPONENT)
        )
      )
    },
    shouldSkipPoke(timerActive: boolean, timerDueAt: number): boolean {
      return consecutiveMissingRootTicks > 0 && timerActive && performance.now() < timerDueAt
    }
  }
}
