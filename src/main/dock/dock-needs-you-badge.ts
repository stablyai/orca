import type { BotNeedsYouCounts } from '../../shared/bots/bot-change-scope'

// setTimeout's longest delay. A snooze past that waits again from the next wake.
const MAX_TIMER_MS = 2 ** 31 - 1
// Read just after snoozed_until so `snoozed_until <= now` already includes the item.
const WAKE_MARGIN_MS = 250
// A failed read tries again a few times, then waits for the next item or catalog change.
const RETRY_DELAYS_MS = [2_000, 8_000, 30_000]
// A notice stamped further ahead than this was counted before the clock stepped backward.
const NOTICE_CLOCK_SKEW_MS = 1_000

export type DockNeedsYouChange = {
  kinds?: readonly string[]
  needsYou?: BotNeedsYouCounts
}

export type DockBadgeTimer = {
  cancel: () => void
}

export type DockNeedsYouBadgePorts = {
  isEnabled: () => boolean
  onSettingsChanged: (listener: (updates: { notifications?: unknown }) => void) => () => void
  needsYouCounts: (now: number) => Promise<BotNeedsYouCounts | null>
  onBotsChanged: (listener: (event: DockNeedsYouChange) => void) => () => void
  /** Fires when the bot catalog itself changes. Deleting the last bot emits no `botsChanged`. */
  onBotsWritten?: (listener: () => void) => () => void
  setNeedsYouCount: (count: number) => void
  setBadgeEnabled: (enabled: boolean) => void
  now?: () => number
  schedule?: (run: () => void, delayMs: number) => DockBadgeTimer
}

function sumNeedsYou(counts: Readonly<Record<string, number>>): number {
  let total = 0
  for (const value of Object.values(counts)) {
    if (value > 0) {
      total += value
    }
  }
  return total
}

function needsYouMightHaveChanged(kinds: readonly string[] | undefined): boolean {
  if (!kinds || kinds.length === 0) {
    return true
  }
  return kinds.includes('items') || kinds.includes('bot')
}

function defaultSchedule(run: () => void, delayMs: number): DockBadgeTimer {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/**
 * Feeds non-snoozed Needs you totals into the one Dock badge writer.
 * The renderer keeps reporting the unread-workspace floor; this never calls setUnreadDockBadgeCount.
 */
export class DockNeedsYouBadge {
  private revision = 0
  private watching = false
  private stopped = false
  private started = false
  private timer: DockBadgeTimer | null = null
  private retryAttempt = 0
  /** `at` of the newest count applied. An older queued notice must not replace it. */
  private publishedAt = -1
  private readGeneration = 0
  private readInFlight = false
  /** A notice arrived during a read, so one more read should follow without cancelling this one. */
  private rereadAfterFlight = false
  private stopSettings: (() => void) | null = null
  private stopEvents: (() => void) | null = null
  private stopBotsWritten: (() => void) | null = null
  private readonly now: () => number
  private readonly schedule: (run: () => void, delayMs: number) => DockBadgeTimer

  constructor(private readonly ports: DockNeedsYouBadgePorts) {
    this.now = ports.now ?? Date.now
    this.schedule = ports.schedule ?? defaultSchedule
  }

  start(): void {
    if (this.started) {
      return
    }
    this.started = true
    this.stopSettings = this.ports.onSettingsChanged((updates) => {
      if (!('notifications' in updates)) {
        return
      }
      this.applyEnabled(this.ports.isEnabled())
    })
    this.stopEvents = this.ports.onBotsChanged((event) => this.onBotsChanged(event))
    this.stopBotsWritten =
      this.ports.onBotsWritten?.(() => {
        if (this.watching) {
          this.requestReload()
        }
      }) ?? null
    this.applyEnabled(this.ports.isEnabled())
  }

  stop(): void {
    this.stopped = true
    this.watching = false
    this.revision += 1
    this.readInFlight = false
    this.rereadAfterFlight = false
    this.clearTimer()
    this.stopSettings?.()
    this.stopSettings = null
    this.stopEvents?.()
    this.stopEvents = null
    this.stopBotsWritten?.()
    this.stopBotsWritten = null
  }

  private applyEnabled(enabled: boolean): void {
    if (this.stopped) {
      return
    }
    this.ports.setBadgeEnabled(enabled)
    if (!enabled) {
      this.watching = false
      this.revision += 1
      this.publishedAt = -1
      this.readInFlight = false
      this.rereadAfterFlight = false
      this.clearTimer()
      this.ports.setNeedsYouCount(0)
      return
    }
    if (this.watching) {
      return
    }
    this.watching = true
    this.requestReload()
  }

  private onBotsChanged(event: DockNeedsYouChange): void {
    if (!this.watching) {
      return
    }
    if (event.needsYou) {
      // No baseline yet: keep an in-flight read, and accept a current notice once retries stop.
      if (this.publishedAt < 0) {
        if (this.readInFlight || event.needsYou.at > this.now() + NOTICE_CLOCK_SKEW_MS) {
          return
        }
        this.revision += 1
        this.publish(event.needsYou)
        return
      }
      // Reject before touching revision, so a stale notice cannot drop an in-flight reload.
      if (this.isStaleNotice(event.needsYou.at)) {
        // Behind the applied stamp: the clock stepped back, even if delivery was slow.
        // A stamp ahead of now is an old-clock notice, so it does not start a read.
        if (event.needsYou.at < this.publishedAt) {
          this.scheduleReread()
        }
        return
      }
      this.revision += 1
      this.publish(event.needsYou)
      return
    }
    if (needsYouMightHaveChanged(event.kinds)) {
      this.requestReload()
    }
  }

  private requestReload(): void {
    this.retryAttempt = 0
    void this.reload()
  }

  /** Read again without cancelling a read that is already waiting on the store. */
  private scheduleReread(): void {
    if (this.readInFlight) {
      this.rereadAfterFlight = true
      return
    }
    this.requestReload()
  }

  private async reload(): Promise<void> {
    const revision = this.revision + 1
    this.revision = revision
    const generation = this.readGeneration + 1
    this.readGeneration = generation
    this.readInFlight = true
    let counts: BotNeedsYouCounts | null = null
    let failed = false
    try {
      counts = await this.ports.needsYouCounts(this.now())
    } catch (error) {
      console.warn('[dock] Needs you badge count failed', error)
      failed = true
    }
    if (generation !== this.readGeneration) {
      return
    }
    this.readInFlight = false
    const again = this.rereadAfterFlight
    this.rereadAfterFlight = false
    if (!this.watching || this.stopped) {
      return
    }
    if (again) {
      this.requestReload()
      return
    }
    if (revision !== this.revision) {
      return
    }
    if (failed || !counts) {
      this.scheduleRetry(revision)
      return
    }
    this.publish(counts)
  }

  private scheduleRetry(revision: number): void {
    if (revision !== this.revision || !this.watching) {
      return
    }
    const delayMs = RETRY_DELAYS_MS[this.retryAttempt]
    if (delayMs === undefined) {
      return
    }
    this.retryAttempt += 1
    this.holdTimer(() => {
      if (revision !== this.revision || !this.watching) {
        return
      }
      void this.reload()
    }, delayMs)
  }

  /** A queued notice older than the applied count, or stamped ahead of a clock that stepped back. */
  private isStaleNotice(at: number): boolean {
    return at < this.publishedAt || at > this.now() + NOTICE_CLOCK_SKEW_MS
  }

  private publish(counts: BotNeedsYouCounts): void {
    // Direct reads always apply, including after the clock steps backward.
    this.publishedAt = counts.at
    this.retryAttempt = 0
    this.ports.setNeedsYouCount(sumNeedsYou(counts.counts))
    this.arm(counts.at, counts.staleInMs)
  }

  private arm(at: number, staleInMs: number | undefined): void {
    this.clearTimer()
    if (staleInMs === undefined || !Number.isFinite(staleInMs) || staleInMs < 0) {
      return
    }
    const dueAt = at + staleInMs
    const wait = Math.min(Math.max(dueAt - this.now(), 0) + WAKE_MARGIN_MS, MAX_TIMER_MS)
    this.holdTimer(() => {
      if (!this.watching) {
        return
      }
      // setTimeout cannot wait a year-long snooze in one turn. Wake again until it is due.
      if (this.now() < dueAt) {
        this.arm(dueAt, 0)
        return
      }
      void this.reload()
    }, wait)
  }

  /** One timer. A late callback from the previous wait does not cancel the new one. */
  private holdTimer(run: () => void, delayMs: number): void {
    this.clearTimer()
    const timer = this.schedule(() => {
      if (this.timer !== timer) {
        return
      }
      this.timer = null
      run()
    }, delayMs)
    this.timer = timer
  }

  private clearTimer(): void {
    this.timer?.cancel()
    this.timer = null
  }
}
