// Compact figures for transcript heads: durations, costs.

/** `840ms`, `4.2s`, `1m 05s`, `2h 03m`. */
export function formatTspDuration(ms: number): string {
  const safe = Math.max(0, ms)
  if (safe < 1000) {
    return `${Math.round(safe)}ms`
  }
  if (safe < 60_000) {
    return `${(safe / 1000).toFixed(safe < 10_000 ? 1 : 0)}s`
  }
  const totalSeconds = Math.floor(safe / 1000)
  if (totalSeconds < 3600) {
    return `${Math.floor(totalSeconds / 60)}m ${String(totalSeconds % 60).padStart(2, '0')}s`
  }
  const totalMinutes = Math.floor(totalSeconds / 60)
  return `${Math.floor(totalMinutes / 60)}h ${String(totalMinutes % 60).padStart(2, '0')}m`
}

/** Seconds-only clock for live counters, so the head does not tick every frame: `0s`, `12s`, `1m 05s`. */
export function formatTspElapsed(ms: number): string {
  const safe = Math.max(0, ms)
  return safe < 60_000 ? `${Math.floor(safe / 1000)}s` : formatTspDuration(safe)
}

export function formatTspCost(usd: number): string {
  if (usd <= 0) {
    return '$0'
  }
  return usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}
