// Retry an unavailable service together, but let a missing Calendar back off independently.
import { GoogleToolError } from './google-api-client'

const MAX_BACKOFF_MS = 30 * 60_000
const RATE_LIMIT_BACKOFF_MS = 60_000
const ERROR_BACKOFF_MS = 5 * 60_000

type GoogleTriggerService = 'gmail' | 'calendar'

function key(account: string, service: GoogleTriggerService, calendarId?: string): string {
  return JSON.stringify([account, service, calendarId])
}

export class GoogleTriggerBackoff {
  private readonly backoff = new Map<string, { until: number; failures: number }>()

  // A rate limit or an outage pauses that account's service, longer each time, never the others.
  async runService(
    account: string,
    service: GoogleTriggerService,
    now: number,
    check: () => Promise<void>
  ): Promise<void> {
    const id = key(account, service)
    if (this.paused(id, now)) {
      return
    }
    try {
      await check()
      this.backoff.delete(id)
    } catch (error) {
      this.record(id, now, error, `${service} check for ${account}`)
    }
  }

  // Only a missing calendar backs off alone; any other failure pauses the account's Calendar checks.
  async runCalendar(
    account: string,
    calendarId: string,
    now: number,
    check: () => Promise<void>
  ): Promise<void> {
    const id = key(account, 'calendar', calendarId)
    if (this.paused(id, now)) {
      return
    }
    try {
      await check()
      this.backoff.delete(id)
    } catch (error) {
      if (!(error instanceof GoogleToolError && error.status === 404)) {
        throw error
      }
      this.record(id, now, error, `calendar ${calendarId} check for ${account}`)
    }
  }

  private paused(id: string, now: number): boolean {
    const entry = this.backoff.get(id)
    return entry !== undefined && now < entry.until
  }

  private record(id: string, now: number, error: unknown, label: string): void {
    const failures = (this.backoff.get(id)?.failures ?? 0) + 1
    const limited = error instanceof GoogleToolError && error.status === 429
    const base = limited ? RATE_LIMIT_BACKOFF_MS : ERROR_BACKOFF_MS
    this.backoff.set(id, {
      failures,
      until: now + Math.min(base * 2 ** (failures - 1), MAX_BACKOFF_MS)
    })
    if (failures === 1) {
      console.warn(`[google] ${label} failed; backing off`, error)
    }
  }
}
