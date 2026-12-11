import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { RELAY_HOST_REACHABILITY_STREAK } from './relay-host-reachability-latch'
import type { RelayRetryDelays } from './mobile-relay-retry-delays'

export function isDirectorRefusal(error: Error | null): boolean {
  return error instanceof RelayDirectorHttpError && error.status === 401
}

// A director 401 can be stale (a moved host, a pending install it has not seen yet), so the first ones keep the
// normal backoff. Once as many attempts in a row end in one as it takes to show "Relay refused access", retries
// take the slow credential reprobe cadence instead of asking the director again every few seconds.
export class RelayDirectorRefusalStreak {
  private attempts = 0

  // Any other outcome ends the streak: the director's answer is no longer the latest evidence.
  note(error: Error | null): void {
    this.attempts = isDirectorRefusal(error) ? this.attempts + 1 : 0
  }

  clear(): void {
    this.attempts = 0
  }

  // Null while the streak may still be stale. The cadence follows the failure count, so a user action or app
  // resume (which reset it and dial at once) restarts the slow waits at their shortest.
  slowDelayMs(delays: RelayRetryDelays, failureCount: number, floorMs: number): number | null {
    if (this.attempts < RELAY_HOST_REACHABILITY_STREAK) {
      return null
    }
    const step = Math.min(Math.max(0, failureCount - RELAY_HOST_REACHABILITY_STREAK), 8)
    return Math.max(floorMs, delays.gateReprobeDelayMs(step))
  }
}
