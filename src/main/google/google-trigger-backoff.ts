// Retry an unavailable service together, but let a missing Calendar back off independently.
import { GoogleToolError } from './google-api-client'

const MAX_BACKOFF_MS = 30 * 60_000
const RATE_LIMIT_BACKOFF_MS = 60_000
const ERROR_BACKOFF_MS = 5 * 60_000

export class GoogleTriggerBackoff {
  private readonly backoff = new Map<string, { until: number; failures: number }>()

  clearCalendar(account: string, calendarId: string): void {
    this.backoff.delete(JSON.stringify([account, 'calendar', calendarId]))
  }

  // A rate limit or an outage pauses that account's service, longer each time, never the others.
  async run(
    account: string,
    service: 'gmail' | 'calendar',
    now: number,
    check: () => Promise<void>,
    calendarId?: string
  ): Promise<void> {
    const key = JSON.stringify([account, service, calendarId])
    const paused = this.backoff.get(key)
    if (paused && now < paused.until) {
      return
    }
    try {
      await check()
      this.backoff.delete(key)
    } catch (error) {
      if (calendarId !== undefined && !(error instanceof GoogleToolError && error.status === 404)) {
        throw error
      }
      const failures = (paused?.failures ?? 0) + 1
      const limited = error instanceof GoogleToolError && error.status === 429
      const base = limited ? RATE_LIMIT_BACKOFF_MS : ERROR_BACKOFF_MS
      this.backoff.set(key, {
        failures,
        until: now + Math.min(base * 2 ** (failures - 1), MAX_BACKOFF_MS)
      })
      if (failures === 1) {
        console.warn(
          `[google] ${service}${calendarId ? ` ${calendarId}` : ''} check for ${account} failed; backing off`,
          error
        )
      }
    }
  }
}
