import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { RELAY_HOST_REACHABILITY_STREAK } from './relay-host-reachability-latch'
import type { RelayRetryDelays } from './mobile-relay-retry-delays'

// Director 401s also come from transient edge states (a verify timeout, a cached refusal, an export freeze, a
// director booting before it is seeded), which clear within about a minute.
const RELAY_DIRECTOR_REFUSAL_SLOW_AFTER_MS = 90_000
// A refusal this long past the wait booked after it is old news: a fresh one starts a new streak.
const RELAY_DIRECTOR_REFUSAL_STALE_MS = 5 * 60_000
const RELAY_DIRECTOR_REFUSAL_MAX_SLOW_STEP = 8

export function isDirectorRefusal(error: Error | null): boolean {
  return error instanceof RelayDirectorHttpError && error.status === 401
}

// A director 401 can be stale (a moved host, a pending install it has not seen yet), so it keeps the normal
// backoff until the refusals have lasted 90 s over at least as many attempts as the screen's refused verdict
// needs; only then do retries take the slow credential reprobe cadence.
export class RelayDirectorRefusalStreak {
  private attempts = 0
  private firstAt = 0
  private lastAt = 0
  private slowWaits = 0
  private lastSlowWaitMs = 0

  constructor(private readonly now: () => number) {}

  // Any other outcome ends the streak: the director's answer is no longer the latest evidence.
  note(error: Error | null): void {
    const now = this.now()
    if (
      !isDirectorRefusal(error) ||
      now - this.lastAt > RELAY_DIRECTOR_REFUSAL_STALE_MS + this.lastSlowWaitMs
    ) {
      this.clear()
    }
    if (!isDirectorRefusal(error)) {
      return
    }
    if (this.attempts++ === 0) {
      this.firstAt = now
    }
    this.lastAt = now
  }

  clear(): void {
    this.attempts = this.slowWaits = this.lastSlowWaitMs = 0
  }

  // Null while the streak may still be transient. The step counts this streak's slow waits, capped by the
  // failure count so a user action or app resume (which reset it and dial at once) restarts at the shortest wait.
  slowDelayMs(delays: RelayRetryDelays, failureCount: number, floorMs: number): number | null {
    if (
      this.attempts < RELAY_HOST_REACHABILITY_STREAK ||
      this.now() - this.firstAt < RELAY_DIRECTOR_REFUSAL_SLOW_AFTER_MS
    ) {
      return null
    }
    const step = Math.min(this.slowWaits++, failureCount - 1, RELAY_DIRECTOR_REFUSAL_MAX_SLOW_STEP)
    this.lastSlowWaitMs = Math.max(floorMs, delays.gateReprobeDelayMs(Math.max(0, step)))
    return this.lastSlowWaitMs
  }
}
