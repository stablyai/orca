import { RetryAfterFloor } from '../../../network/retry-after-floor'
import { isBackgroundRefreshSuspended, onSystemResume } from '../../../power/system-power-lifecycle'
import type { CoordinatedRelayBroker } from './relay-coordinated-broker'

const RETRY_BASE_MS = 1_000
const RETRY_MAX_MS = 5 * 60_000

// Jitter prevents sustained outages from overloading auth/director; allow only one pending retry.
export class RelayRetrySchedule {
  private timer: ReturnType<typeof setTimeout> | null = null
  private attempt = 0
  private readonly due = new RetryAfterFloor()
  private readonly floor = new RetryAfterFloor()
  private pendingRetry: (() => void) | null = null
  private readonly settledWaiters = new Set<() => void>()

  constructor(private readonly random: () => number = Math.random) {}

  get pending(): boolean {
    return this.timer !== null
  }

  get attempts(): number {
    return this.attempt
  }

  get retryAt(): number | null {
    return this.timer ? Date.now() + this.due.remainingMs() : null
  }

  settled(): Promise<void> {
    return this.timer
      ? new Promise((resolve) => this.settledWaiters.add(resolve))
      : Promise.resolve()
  }

  // maxMs lowers the backoff ceiling for one attempt; Retry-After can still push past it.
  schedule(retryAfterMs: number, retry: () => void, maxMs = RETRY_MAX_MS, minCapMs = 0): void {
    if (this.timer) {
      return
    }
    const delayMs = this.nextDelayMs(retryAfterMs, maxMs, minCapMs)
    this.due.set(delayMs)
    this.floor.set(retryAfterMs)
    this.pendingRetry = retry
    this.timer = setTimeout(() => this.fire(retry), delayMs)
  }

  /**
   * Draws the next backoff delay and advances the ladder. Jitter lands on top of Retry-After: a
   * shared Retry-After would otherwise bring every refused host back in the same instant. minCapMs
   * keeps the early ladder at least as wide as the spread the caller started from.
   */
  nextDelayMs(retryAfterMs = 0, maxMs = RETRY_MAX_MS, minCapMs = 0): number {
    const exponent = Math.min(this.attempt, Math.ceil(Math.log2(RETRY_MAX_MS / RETRY_BASE_MS)))
    const ladderMs = Math.min(maxMs, RETRY_MAX_MS, RETRY_BASE_MS * 2 ** exponent)
    const capMs = Math.max(ladderMs, Math.min(minCapMs, maxMs))
    this.attempt++
    return retryAfterMs + Math.floor(this.random() * (capMs + 1))
  }

  /** Runs the pending retry now, keeping the backoff, unless its Retry-After has not passed. */
  runNow(): boolean {
    const retry = this.pendingRetry
    if (!this.timer || !retry || this.floor.remainingMs() > 0) {
      return false
    }
    this.fire(retry)
    return true
  }

  /** Drops local jitter on wake while preserving any Retry-After floor and original retry fence. */
  expediteOnResume(): boolean {
    const retry = this.pendingRetry
    if (!this.timer || !retry) {
      return false
    }
    const ms = this.floor.remainingMs()
    if (ms > 0) {
      clearTimeout(this.timer)
      this.due.set(ms)
      this.timer = setTimeout(() => this.fire(retry), ms)
    } else {
      this.reset()
      this.fire(retry)
    }
    return true
  }

  private fire(retry: () => void): void {
    this.clearTimer()
    retry()
    this.settle()
  }

  reset(): void {
    this.attempt = 0
  }

  /** Steps the ladder back to at most `attempts`, keeping the backoff earned so far below it. */
  limitAttempts(attempts: number): void {
    this.attempt = Math.min(this.attempt, attempts)
  }

  // Keeps the attempt count: a superseding reconcile still backs off from it.
  cancel(): void {
    if (this.timer) {
      this.clearTimer()
      this.settle()
    }
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = null
    this.pendingRetry = null
  }

  private settle(): void {
    const waiters = [...this.settledWaiters]
    this.settledWaiters.clear()
    for (const resolve of waiters) {
      resolve()
    }
  }
}

/** Tracks background relay reconciles deferred during OS sleep and wakes them on resume. */
export class RelaySuspendGate {
  private deferred = false
  private readonly deferredFloor = new RetryAfterFloor()
  private deferredIdentityKey: string | undefined
  private unsubscribe: (() => void) | null

  constructor(
    private readonly retry: RelayRetrySchedule,
    private readonly hooks: {
      canResume: () => boolean
      getActiveBroker: () => CoordinatedRelayBroker | null
      onWakeReconcile: (expectedIdentityKey?: string) => void
    }
  ) {
    this.unsubscribe = onSystemResume(() => this.handleResume())
  }

  shouldDeferEnsureLive(): boolean {
    return this.deferredFloor.remainingMs() > 0 || this.deferIfSuspended()
  }

  private runOrDelayWake(): void {
    const ms = this.deferredFloor.remainingMs()
    const identityKey = this.deferredIdentityKey
    this.deferredFloor.clear()
    this.deferredIdentityKey = undefined
    if (ms > 0) {
      // Exactly the floor: wakes are not in step across hosts, so no jitter is needed on top.
      this.retry.schedule(
        ms,
        () => this.hooks.canResume() && this.hooks.onWakeReconcile(identityKey),
        0
      )
    } else {
      this.hooks.onWakeReconcile(identityKey)
    }
  }

  private handleResume(): void {
    const hadDeferred = this.deferred
    this.deferred = false
    if (!this.hooks.canResume()) {
      return
    }
    const broker = this.hooks.getActiveBroker()
    const alive = Boolean(broker && ((broker.isLive?.() ?? true) || broker.isRecovering?.()))
    if (alive) {
      broker?.controlRecovery?.expediteRecovery()
      if (hadDeferred) {
        this.runOrDelayWake()
      }
      return
    }
    if (!this.retry.expediteOnResume()) {
      this.runOrDelayWake()
    }
  }

  deferIfSuspended(background = true): boolean {
    if (!background || !isBackgroundRefreshSuspended()) {
      return false
    }
    return (this.deferred = true)
  }

  deferErrorIfSuspended(retryAfterMs = 0, identityKey?: string): boolean {
    if (!isBackgroundRefreshSuspended()) {
      return false
    }
    this.deferredFloor.extend(retryAfterMs)
    if (identityKey !== undefined) {
      this.deferredIdentityKey = identityKey
    }
    this.retry.reset()
    return (this.deferred = true)
  }

  scheduleRetry(
    retryAfterMs: number,
    isCurrent: () => boolean,
    run: () => void,
    isForeground?: () => boolean,
    identityKey?: string
  ): void {
    this.retry.schedule(retryAfterMs, () => {
      if (isCurrent() && (isForeground?.() || !this.deferErrorIfSuspended(0, identityKey))) {
        run()
      }
    })
  }

  clear(): void {
    this.deferred = false
    this.deferredFloor.clear()
    this.deferredIdentityKey = undefined
  }

  stop(): void {
    this.clear()
    this.unsubscribe?.()
    this.unsubscribe = null
  }
}
