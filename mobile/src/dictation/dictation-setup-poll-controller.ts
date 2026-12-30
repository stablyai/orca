type PollState = {
  visible: boolean
  foreground: boolean
  polling: boolean
}

export type RefreshResult = boolean | 'restoring' | undefined

export class DictationSetupPollController {
  private state: PollState = { visible: false, foreground: false, polling: false }
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlight = false
  private immediateRefreshPending = false
  private refreshWaiters: Array<() => void> = []
  private disposed = false
  // Every explicit setPolling supersedes in-flight reads, preventing late results from undoing a stop or restart.
  private pollingRevision = 0
  private restoreDelay = 0

  constructor(
    private readonly refresh: () => Promise<RefreshResult>,
    private readonly intervalMs: number
  ) {}

  setVisible(visible: boolean): void {
    this.update({ visible })
  }

  setForeground(foreground: boolean): void {
    this.update({ foreground })
  }

  setPolling(polling: boolean): void {
    this.pollingRevision += 1
    this.restoreDelay = 0
    this.update({ polling })
  }

  refreshNow(): Promise<void> {
    if (this.disposed || !this.isEligible()) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.refreshWaiters.push(resolve)
      this.requestRefresh(true)
    })
  }

  dispose(): void {
    this.disposed = true
    this.immediateRefreshPending = false
    this.clearTimer()
    this.resolveRefreshWaiters()
  }

  private update(next: Partial<PollState>): void {
    if (this.disposed) {
      return
    }
    const wasEligible = this.isEligible()
    const wasPolling = this.state.polling
    this.state = { ...this.state, ...next }

    if (!this.isEligible()) {
      this.immediateRefreshPending = false
      this.clearTimer()
      return
    }
    if (!wasEligible) {
      this.requestRefresh(true)
      return
    }
    if (!this.state.polling) {
      this.clearTimer()
      return
    }
    if (!wasPolling) {
      this.scheduleRefresh()
    }
  }

  private isEligible(): boolean {
    return this.state.visible && this.state.foreground
  }

  private requestRefresh(immediate: boolean): void {
    if (this.inFlight) {
      this.immediateRefreshPending ||= immediate
      return
    }
    this.clearTimer()
    this.inFlight = true
    void this.runRefresh()
  }

  private async runRefresh(): Promise<void> {
    // Capture the intent this read answers; setPolling during the read makes it stale.
    const revisionAtStart = this.pollingRevision
    let shouldContinue: RefreshResult
    try {
      shouldContinue = await this.refresh()
    } catch {
      // A transient read failure preserves the current lifecycle for a later retry.
      shouldContinue = undefined
    } finally {
      this.inFlight = false
    }

    // Apply only if no explicit stop/restart superseded this read.
    if (shouldContinue !== undefined && this.pollingRevision === revisionAtStart) {
      this.state.polling = Boolean(shouldContinue)
      // A stalled offline import can outlive the screen. Keep watching for a late install.
      this.restoreDelay =
        shouldContinue === 'restoring'
          ? Math.min((this.restoreDelay || this.intervalMs) * 2, 30_000)
          : 0
    }
    if (this.disposed || !this.isEligible()) {
      this.resolveRefreshWaiters()
      return
    }
    if (this.immediateRefreshPending) {
      this.immediateRefreshPending = false
      this.requestRefresh(true)
      return
    }
    this.resolveRefreshWaiters()
    if (this.state.polling) {
      this.scheduleRefresh()
    }
  }

  private scheduleRefresh(): void {
    if (this.timer !== null || this.inFlight || !this.isEligible() || !this.state.polling) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.requestRefresh(false)
    }, this.restoreDelay || this.intervalMs)
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private resolveRefreshWaiters(): void {
    const waiters = this.refreshWaiters.splice(0)
    for (const resolve of waiters) {
      resolve()
    }
  }
}
