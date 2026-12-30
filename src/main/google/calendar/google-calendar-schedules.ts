import type { GoogleApi } from '../google-api-client'
import { calendarChangedSince, upcomingEvents, type UpcomingEvent } from './google-calendar-changes'

// The coming-day list is rebuilt at least this often, so a missed change can't hide a meeting long.
const SCHEDULE_MAX_AGE_MS = 30 * 60_000
const SEED_RETRY_MS = 60 * 60_000

export class GoogleCalendarSchedules {
  private readonly schedules = new Map<string, { builtAt: number; events: UpcomingEvent[] }>()
  private readonly seedFailedAt = new Map<string, number>()

  clear(): void {
    this.schedules.clear()
    this.seedFailedAt.clear()
  }

  prune(now: number): void {
    for (const [key, failed] of this.seedFailedAt) {
      if (now - failed >= SEED_RETRY_MS) {
        this.seedFailedAt.delete(key)
      }
    }
    for (const [key, schedule] of this.schedules) {
      if (now - schedule.builtAt >= SCHEDULE_MAX_AGE_MS) {
        this.schedules.delete(key)
      }
    }
  }

  forget(account: string, id: string): void {
    const key = `${account} ${id}`
    // A calendar without a token may reuse its schedule until the next seed attempt.
    if (!this.seedFailedAt.has(key)) {
      this.schedules.delete(key)
    }
  }

  async get(
    api: GoogleApi,
    account: string,
    calendarId: string,
    saved: { syncToken?: string },
    now: number
  ): Promise<UpcomingEvent[]> {
    const key = `${account} ${calendarId}`
    let changed = false
    // A calendar too big to seed a token for is kept fresh by the schedule's age alone.
    if (saved.syncToken || now - (this.seedFailedAt.get(key) ?? -Infinity) >= SEED_RETRY_MS) {
      const synced = await calendarChangedSince(api, calendarId, saved.syncToken)
      changed = synced.changed
      saved.syncToken = synced.syncToken
      if (!synced.syncToken) {
        this.seedFailedAt.set(key, now)
      }
    }
    const built = this.schedules.get(key)
    if (built && !changed && now - built.builtAt < SCHEDULE_MAX_AGE_MS) {
      return built.events
    }
    // A failed refresh must not make the old schedule reusable with the advanced sync token.
    this.schedules.delete(key)
    const events = await upcomingEvents(api, calendarId, now)
    this.schedules.set(key, { builtAt: now, events })
    return events
  }
}
