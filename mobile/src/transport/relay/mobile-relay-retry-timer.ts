import type { ScheduleTimer } from '../../platform/timer-scheduler'

export type RetryTimerDependencies = {
  now: () => number
  setTimer: ScheduleTimer
  clearTimer: typeof clearTimeout
}

// The controller's single pending retry. While no screen holds the host, cooldown retries pause
// until a holder, app resume or network change; gate reprobe ticks keep running (they escalate to 15 min).
export class RelayRetryTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  // Due time of a reprobe tick (the only timer that runs under a gate); 0 when none is armed.
  private tickDueAt = 0
  private held = true
  // A reprobe tick re-reads credentials slowly; only a cooldown retry pauses on release.
  private tickArmed = false
  private paused = false
  // The cooldown retry, kept while paused so a returning holder re-arms it instead of stranding recovery.
  private retry: { dueAt: number; fire: () => void } | null = null

  constructor(
    private readonly dependencies: RetryTimerDependencies,
    private readonly onPaused: () => void
  ) {}

  isPaused = (): boolean => this.paused

  now = (): number => this.dependencies.now()

  remainingTickMs = (): number => Math.max(0, this.tickDueAt - this.dependencies.now())

  setHeld(held: boolean, gated: boolean): void {
    if (held === this.held) {
      return
    }
    this.held = held
    const retry = this.retry
    if (held) {
      this.paused = false
      if (retry && !this.timer) {
        this.arm(Math.max(0, retry.dueAt - this.dependencies.now()), retry.fire)
      }
    } else if (!gated && this.timer && !this.tickArmed) {
      this.clear()
      this.retry = retry
      this.pause()
    }
  }

  // A cooldown may finish before a new network's direct head start expires.
  whenHeld(fire: () => void): void {
    if (this.held) {
      fire()
    } else {
      this.scheduleRetry(0, fire)
    }
  }

  scheduleRetry(delay: number, fire: () => void): void {
    const dueAt = this.dependencies.now() + delay
    if (this.timer) {
      // A handoff dial's failure can book a shorter cooldown than the old network's pending timer.
      if (this.tickArmed || !this.retry || dueAt >= this.retry.dueAt) {
        return
      }
      this.clear()
    }
    this.retry = { dueAt, fire }
    if (!this.held) {
      this.pause()
      return
    }
    this.arm(delay, fire)
  }

  scheduleTick(delay: number, fire: () => void): void {
    if (this.timer) {
      return
    }
    this.tickDueAt = this.dependencies.now() + delay
    this.arm(delay, fire)
    this.tickArmed = true
  }

  clear(): void {
    this.retry = null
    this.tickDueAt = 0
    this.tickArmed = false
    if (this.timer) {
      this.dependencies.clearTimer(this.timer)
      this.timer = null
    }
  }

  forgetPause(): void {
    this.paused = false
  }

  private arm(delay: number, fire: () => void): void {
    this.tickArmed = false
    this.timer = this.dependencies.setTimer(() => {
      this.timer = null
      this.tickArmed = false
      this.retry = null
      fire()
    }, delay)
  }

  private pause(): void {
    if (!this.paused) {
      this.paused = true
      this.onPaused()
    }
  }
}
