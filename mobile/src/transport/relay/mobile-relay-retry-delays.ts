import { MOBILE_RELAY_CLOSE_CODE } from '../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { isRelayHostOffline } from './relay-credential-eligibility'
import type { RelayRedial } from './relay-recovery-failure-count'

// Back off resume closes and silent NAT rebinds to avoid connected/disconnected churn.
const RELAY_BACKOFF_MIN_MS = 250
const RELAY_BACKOFF_BASE_MS = 500
const RELAY_BACKOFF_CEILING_MS = 30_000
export const RELAY_STABLE_CONNECTION_MS = RELAY_BACKOFF_CEILING_MS
// Known-offline desktop: each try lands in [ceiling/2, ceiling] as the ceiling doubles 10 -> 20 -> 40 -> 60 s,
// so waits start at 5-10 s. A user action, app resume or network move restarts it; only a passive screen waits up to 60 s.
const RELAY_HOST_OFFLINE_RETRY_BASE_MS = 10_000
export const RELAY_HOST_OFFLINE_RETRY_CEILING_MS = 60_000
// One jittered quick redial (attach timeout, 1001 close): late enough for the desktop to re-seat after a
// relay restart, spread so phones do not arrive together after a cell-wide event.
const RELAY_QUICK_REDIAL_MIN_MS = 1_000
const RELAY_QUICK_REDIAL_MAX_MS = 2_000
// A desktop that lost its control redials within 3 s (RECONNECT_SPREAD_MS); the one early dial goes out after that.
const RELAY_HOST_RETURNING_MIN_MS = 3_000
// Spare dials (foreground hedge, lease rotation) back off on their own streak, apart from the live
// session's: each wait lands in [ceiling/2, ceiling] as the ceiling doubles from 5 s (15 s when the
// host is offline or the cell is draining) to 60 s.
const RELAY_SPARE_DIAL_BASE_MS = 5_000
const RELAY_SPARE_DIAL_SLOW_BASE_MS = 15_000
const RELAY_SPARE_DIAL_CEILING_MS = 60_000
// Keep slow reprobes under gates so relay-only phones can recover; escalate/jitter to bound revoked-device traffic and fleet synchronization.
const RELAY_GATE_REPROBE_BASE_MS = 60_000
const RELAY_GATE_REPROBE_CEILING_MS = 15 * 60_000
export class RelayRetryDelays {
  constructor(private readonly randomBytes: (length: number) => Uint8Array) {}

  // Retry-After may increase delay, never accelerate dialing.
  transportDelayMs(consecutiveFailures: number, floorMs = 0): number {
    const exponent = Math.max(0, consecutiveFailures - 1)
    const cap = Math.min(RELAY_BACKOFF_CEILING_MS, RELAY_BACKOFF_BASE_MS * 2 ** exponent)
    // Full jitter (uniform in [0, cap)), floored so retries never busy-loop.
    return Math.max(RELAY_BACKOFF_MIN_MS, floorMs, Math.floor(cap * this.jitterFraction()))
  }

  failureDelayMs(
    hostOffline: boolean,
    failures: number,
    redial: RelayRedial | null,
    floorMs: number
  ): number {
    if (redial) {
      const minMs = redial === 'quick' ? RELAY_QUICK_REDIAL_MIN_MS : RELAY_HOST_RETURNING_MIN_MS
      return Math.max(floorMs, this.quickRedialMs(minMs))
    }
    return hostOffline
      ? this.hostOfflineDelayMs(failures)
      : this.transportDelayMs(failures, floorMs)
  }

  private hostOfflineDelayMs(consecutiveFailures: number): number {
    const ceiling = Math.min(
      RELAY_HOST_OFFLINE_RETRY_CEILING_MS,
      RELAY_HOST_OFFLINE_RETRY_BASE_MS * 2 ** Math.min(Math.max(0, consecutiveFailures - 1), 8)
    )
    return Math.floor((ceiling / 2) * (1 + this.jitterFraction()))
  }

  spareDialDelayMs(streak: number, error: Error | null): number {
    const slow =
      isRelayHostOffline(error) ||
      (error instanceof RelayOuterError && error.code === MOBILE_RELAY_CLOSE_CODE.DRAINING)
    const base = slow ? RELAY_SPARE_DIAL_SLOW_BASE_MS : RELAY_SPARE_DIAL_BASE_MS
    const ceiling = Math.min(RELAY_SPARE_DIAL_CEILING_MS, base * 2 ** Math.min(streak - 1, 8))
    return Math.floor((ceiling / 2) * (1 + this.jitterFraction()))
  }

  private quickRedialMs(minMs: number): number {
    const span = RELAY_QUICK_REDIAL_MAX_MS - RELAY_QUICK_REDIAL_MIN_MS
    return minMs + Math.floor(span * this.jitterFraction())
  }

  gateReprobeDelayMs(streak: number): number {
    const base = Math.min(
      RELAY_GATE_REPROBE_CEILING_MS,
      RELAY_GATE_REPROBE_BASE_MS * 2 ** Math.min(streak, 8)
    )
    return Math.floor(base * (0.75 + 0.5 * this.jitterFraction()))
  }

  private jitterFraction(): number {
    const [high, low] = this.randomBytes(2)
    return (((high ?? 0) << 8) | (low ?? 0)) / 0x1_00_00
  }
}
