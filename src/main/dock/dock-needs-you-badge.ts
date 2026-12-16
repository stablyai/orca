import type { BotNeedsYouCounts } from '../../shared/bots/bot-change-scope'

// setTimeout's longest delay. A snooze past that waits again from the next wake.
const MAX_TIMER_MS = 2 ** 31 - 1
// Read just after snoozed_until so `snoozed_until <= now` already includes the item.
const WAKE_MARGIN_MS = 250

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
  private stopSettings: (() => void) | null = null
  private stopEvents: (() => void) | null = null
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
    this.applyEnabled(this.ports.isEnabled())
  }

  stop(): void {
    this.stopped = true
    this.watching = false
    this.revision += 1
    this.clearTimer()
    this.stopSettings?.()
    this.stopSettings = null
    this.stopEvents?.()
    this.stopEvents = null
  }

  private applyEnabled(enabled: boolean): void {
    if (this.stopped) {
      return
    }
    this.ports.setBadgeEnabled(enabled)
    if (!enabled) {
      this.watching = false
      this.revision += 1
      this.clearTimer()
      this.ports.setNeedsYouCount(0)
      return
    }
    if (this.watching) {
      return
    }
    this.watching = true
    void this.reload()
  }

  private onBotsChanged(event: DockNeedsYouChange): void {
    if (!this.watching) {
      return
    }
    if (event.needsYou) {
      this.revision += 1
      this.publish(event.needsYou)
      return
    }
    if (needsYouMightHaveChanged(event.kinds)) {
      void this.reload()
    }
  }

  private async reload(): Promise<void> {
    const revision = this.revision + 1
    this.revision = revision
    let counts: BotNeedsYouCounts | null
    try {
      counts = await this.ports.needsYouCounts(this.now())
    } catch (error) {
      console.warn('[dock] Needs you badge count failed', error)
      return
    }
    if (revision !== this.revision || !this.watching) {
      return
    }
    if (!counts) {
      return
    }
    this.publish(counts)
  }

  private publish(counts: BotNeedsYouCounts): void {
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
    this.timer = this.schedule(() => {
      this.timer = null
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

  private clearTimer(): void {
    this.timer?.cancel()
    this.timer = null
  }
}
