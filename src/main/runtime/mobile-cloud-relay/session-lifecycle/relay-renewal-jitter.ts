// Cell recreates synchronize lease cohorts; ±10% jitter prevents recurring fleet-wide renewal bursts.
export const RELAY_RENEWAL_JITTER_RATIO = 0.1

export const RELAY_RENEWAL_SAFETY_MARGIN_MS = 90_000

// Something just issued yet already due means a wrong clock (or a very short lifetime), and renewing
// at once would repeat in a tight loop. Half of what is left keeps short lifetimes renewed in time.
const RENEWAL_FLOOR_MS = 30_000
const RENEWAL_FLOOR_MIN_MS = 5_000

function renewalFloorMs(remaining: number): number {
  return remaining > 0
    ? Math.max(RENEWAL_FLOOR_MIN_MS, Math.min(RENEWAL_FLOOR_MS, Math.floor(remaining / 2)))
    : RENEWAL_FLOOR_MS
}

// Early rebind resets the full TTL; late renewal expires the lease. Shrink the base to fit upward jitter without clipping.
export function relayRenewalDelayMs(expiresAt: number, now: number, random: () => number): number {
  const remaining = expiresAt - now
  const latest = remaining - RELAY_RENEWAL_SAFETY_MARGIN_MS
  const floor = renewalFloorMs(remaining)
  if (latest <= floor) {
    return floor
  }
  const base = latest / (1 + RELAY_RENEWAL_JITTER_RATIO)
  const jittered = base * (1 + (random() * 2 - 1) * RELAY_RENEWAL_JITTER_RATIO)
  return Math.max(floor, Math.min(Math.floor(jittered), latest))
}
