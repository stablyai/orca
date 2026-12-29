import {
  isBackgroundRefreshSuspended,
  subscribeSystemPowerLifecycle
} from '../../../power/system-power-lifecycle'

type SubscribeResume = (onResume: () => void) => () => void

const subscribeResume: SubscribeResume = (onResume) =>
  subscribeSystemPowerLifecycle({ onSuspend: () => {}, onResume })

// A one-shot timer due at a wall-clock time. Node timers run on a clock that stops while the
// machine sleeps, so a relay token renewal due during a sleep would fire that much later after
// wake, after the token's wall-clock expiry: the relay then closes the still-live control 4401.
// On resume, a task already due runs at once; one not yet due is re-armed from the wall clock.
export class RelayWallClockTimer {
  private timer: ReturnType<typeof setTimeout> | null = null
  private unsubscribe: (() => void) | null = null
  private dueAt = 0
  private task: (() => void) | null = null

  constructor(
    private readonly now: () => number = Date.now,
    private readonly onResume: SubscribeResume = subscribeResume,
    private readonly isSuspended: () => boolean = isBackgroundRefreshSuspended
  ) {}

  schedule(delayMs: number, task: () => void): void {
    this.cancel()
    this.dueAt = this.now() + delayMs
    this.task = task
    if (!this.isSuspended()) {
      this.arm(delayMs)
    }
    // The lifecycle reports the current state on subscribe; only later resumes count. On each
    // resume a due task runs, and one not yet due is re-armed for the time left on the wall clock
    // (the timer clock lost the whole sleep).
    let subscribed = false
    this.unsubscribe = this.onResume(() => {
      if (!subscribed || this.task !== task) {
        return
      }
      const left = this.dueAt - this.now()
      if (left <= 0) {
        this.fire()
      } else {
        this.arm(left)
      }
    })
    subscribed = true
  }

  cancel(): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = null
    this.unsubscribe?.()
    this.unsubscribe = null
    this.task = null
  }

  private arm(delayMs: number): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = setTimeout(() => this.fire(), delayMs)
  }

  private fire(): void {
    // Keep the resume listener armed so a DarkWake timer tick defers until a real wake.
    if (this.isSuspended()) {
      clearTimeout(this.timer ?? undefined)
      this.timer = null
      return
    }
    const task = this.task
    this.cancel()
    task?.()
  }
}
