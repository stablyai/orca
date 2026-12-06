import { RateLimitServiceFetchQueue } from './service-fetch-queue'
import {
  MIN_REFETCH_MS,
  DEFERRED_STARTUP_ACTIVE_REFRESH_MS,
  normalizePollingInterval
} from './service-types'

export abstract class RateLimitServicePollClock extends RateLimitServiceFetchQueue {
  protected abstract shouldBackgroundPoll(): boolean
  protected abstract refreshIfWatched(): Promise<void>
  private nextWatchedPollAt = Infinity
  private nextCodexAutoResetAt = Infinity
  private codexAutoResetPoller: (() => Promise<void>) | null = null

  setPollingInterval(ms: number): void {
    this.pollInterval = normalizePollingInterval(ms)
    if (this.timer) {
      this.nextWatchedPollAt = performance.now() + this.pollInterval
      this.schedulePoll()
    }
  }

  setCodexAutoResetPoller(poller: (() => Promise<void>) | null): void {
    if (this.codexAutoResetPoller === poller) {
      return
    }
    this.codexAutoResetPoller = poller
    if (this.timer) {
      this.nextCodexAutoResetAt = poller ? performance.now() : Infinity
      this.schedulePoll()
    }
  }

  protected startTimer(): void {
    const now = performance.now()
    this.nextWatchedPollAt = now + this.pollInterval
    this.nextCodexAutoResetAt = this.codexAutoResetPoller ? now : Infinity
    this.schedulePoll()
  }

  private schedulePoll(): void {
    // Opt-in checks share the timer without changing the watched providers’ cadence.
    this.stopTimer()
    const next = Math.min(this.nextWatchedPollAt, this.nextCodexAutoResetAt)
    this.timer = setTimeout(() => this.poll(), Math.max(1, Math.ceil(next - performance.now())))
  }

  private poll(): void {
    const now = performance.now()
    const updateWatchedUsage = this.nextWatchedPollAt <= now
    const checkCodexReset = this.nextCodexAutoResetAt <= now ? this.codexAutoResetPoller : null
    if (updateWatchedUsage) {
      this.nextWatchedPollAt = now + this.pollInterval
    }
    if (checkCodexReset) {
      this.nextCodexAutoResetAt = now + MIN_REFETCH_MS
    }
    this.schedulePoll()
    if (updateWatchedUsage && this.shouldBackgroundPoll()) {
      void this.fetchAll()
    }
    if (checkCodexReset) {
      void checkCodexReset().catch((error: unknown) => {
        console.warn('[codex-accounts] Could not check the expiring reset credit:', error)
      })
    }
  }

  protected stopTimer(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
  }

  protected scheduleDeferredStartupRefresh(): void {
    this.clearDeferredStartupRefresh()
    this.deferredStartupRefreshTimer = setTimeout(() => {
      this.deferredStartupRefreshTimer = null
      void this.refreshIfWatched()
    }, DEFERRED_STARTUP_ACTIVE_REFRESH_MS)
  }

  protected clearDeferredStartupRefresh(): void {
    if (this.deferredStartupRefreshTimer) {
      clearTimeout(this.deferredStartupRefreshTimer)
      this.deferredStartupRefreshTimer = null
    }
  }
}
