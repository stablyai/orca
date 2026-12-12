import type { UpcomingEvent } from './google-calendar-changes'

function pruneMapKeys(maps: readonly Map<string, unknown>[], keep: (key: string) => boolean): void {
  for (const map of maps) {
    for (const key of map.keys()) {
      if (!keep(key)) {
        map.delete(key)
      }
    }
  }
}

export class GoogleTriggerCaches {
  readonly backoff = new Map<string, { until: number; failures: number }>()
  readonly schedules = new Map<string, { builtAt: number; events: UpcomingEvent[] }>()
  readonly seedFailedAt = new Map<string, number>()

  pruneAccounts(accounts: ReadonlySet<string>): void {
    pruneMapKeys([this.backoff, this.schedules, this.seedFailedAt], (key) =>
      accounts.has(key.slice(0, key.indexOf(' ')))
    )
  }

  pruneCalendars(account: string, calendarIds: ReadonlySet<string>): void {
    const prefix = `${account} `
    pruneMapKeys(
      [this.schedules, this.seedFailedAt],
      (key) => !key.startsWith(prefix) || calendarIds.has(key.slice(prefix.length))
    )
  }

  clear(): void {
    this.backoff.clear()
    this.schedules.clear()
    this.seedFailedAt.clear()
  }
}
