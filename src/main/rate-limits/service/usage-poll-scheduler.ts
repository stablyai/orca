/** Arms a single demand-driven timeout only while usage is watched, disarming completely when idle. */
export class UsagePollScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerTargetAt: number | null = null
  private started = false
  private tickInFlight = false
  private wasWatched = false
  private lastRegularPollAt = 0

  start(): void {
    this.started = true
  }

  stop(): void {
    this.started = false
    this.tickInFlight = false
    this.wasWatched = false
    this.clear()
  }

  markRegularPoll(now: number): void {
    this.lastRegularPollAt = now
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
      this.timerTargetAt = null
    }
  }

  sync(args: {
    isStopped: () => boolean
    isWatched: () => boolean
    pollInterval: number
    nextFailureRetryAt: (now: number) => number | null
    onRegularPoll: () => Promise<void>
    onFailureRetry: () => Promise<void>
    nextBackgroundTaskAt?: (now: number) => number | null
    onBackgroundTask?: () => Promise<void>
    resync: () => void
  }): void {
    const now = Date.now()
    const watched = args.isWatched()
    const backgroundAt = args.nextBackgroundTaskAt?.(now) ?? null
    if (!this.started || args.isStopped() || (!watched && backgroundAt === null)) {
      this.wasWatched = false
      this.clear()
      return
    }
    if (this.tickInFlight) {
      return
    }
    const rearmedFromUnwatched = watched && !this.wasWatched
    this.wasWatched = watched
    if (
      rearmedFromUnwatched &&
      (this.lastRegularPollAt === 0 ||
        now < this.lastRegularPollAt ||
        now - this.lastRegularPollAt >= args.pollInterval)
    ) {
      this.lastRegularPollAt = now
    }
    const regularDueAt = watched ? this.lastRegularPollAt + args.pollInterval : Infinity
    const failureRetryAt = watched ? args.nextFailureRetryAt(now) : null
    const targetAt = Math.min(regularDueAt, failureRetryAt ?? Infinity, backgroundAt ?? Infinity)
    if (!Number.isFinite(targetAt)) {
      this.clear()
      return
    }
    if (this.timer && this.timerTargetAt === targetAt) {
      return
    }
    this.clear()
    this.timerTargetAt = targetAt
    this.timer = setTimeout(
      () => {
        this.timer = null
        this.timerTargetAt = null
        if (!this.started || args.isStopped()) {
          return
        }
        const fireNow = Date.now()
        const fireWatched = args.isWatched()
        const fireBackgroundAt = args.nextBackgroundTaskAt?.(fireNow) ?? null
        this.tickInFlight = true
        const run =
          fireWatched && fireNow >= regularDueAt
            ? ((this.lastRegularPollAt = fireNow), args.onRegularPoll())
            : fireBackgroundAt !== null && fireNow >= fireBackgroundAt
              ? (args.onBackgroundTask?.() ?? Promise.resolve())
              : fireWatched
                ? args.onFailureRetry()
                : Promise.resolve()
        void run
          .catch(() => {})
          .finally(() => {
            this.tickInFlight = false
            args.resync()
          })
      },
      Math.max(0, targetAt - now)
    )
  }
}
