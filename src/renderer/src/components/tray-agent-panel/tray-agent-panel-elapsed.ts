const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

/** Compact age of the current state, matching the notch and dashboard rows: <1m, 12m, 1h 5m. */
export function formatTrayAgentElapsed(since: number, now: number): string {
  const elapsed = Math.max(0, now - since)
  if (elapsed < MINUTE_MS) {
    return '<1m'
  }
  if (elapsed < HOUR_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)}m`
  }
  const hours = Math.floor(elapsed / HOUR_MS)
  const minutes = Math.floor((elapsed % HOUR_MS) / MINUTE_MS)
  return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`
}
