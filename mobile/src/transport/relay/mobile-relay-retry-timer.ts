import type { ScheduleTimer } from '../../platform/timer-scheduler'

type RetryTimerDependencies = {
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

  constructor(
    private readonly dependencies: RetryTimerDependencies,
    private readonly onPaused: () => void
  ) {}

  isPaused = (): boolean => this.paused

  remainingTickMs = (): number => Math.max(0, this.tickDueAt - this.dependencies.now())

  // True when a new holder is owed the retry that was paused.
  setHeld(held: boolean, gated: boolean): boolean {
    if (held === this.held) {
      return false
    }
    this.held = held
    if (!held) {
      if (!gated && this.timer && !this.tickArmed) {
        this.clear()
        this.pause()
      }
      return false
    }
    const owed = this.paused
    this.paused = false
    return owed
  }

  scheduleRetry(delay: number, fire: () => void): void {
    if (this.timer) {
      return
    }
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
