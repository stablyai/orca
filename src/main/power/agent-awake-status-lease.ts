import type { AgentStatusState } from '../../shared/agent-status/contracts/agent-status-types'

export const AGENT_AWAKE_STATUS_STALE_AFTER_MS = 2 * 60 * 60 * 1000
// Shorter quiet window for background repo maintenance: silent agents become pseudo-inactive after 60m.
export const AGENT_MAINTENANCE_ACTIVE_AFTER_MS = 60 * 60 * 1000

export type AgentAwakeStatus = {
  paneKey: string
  state: AgentStatusState
  receivedAt: number
  observedInCurrentRuntime: boolean
  untilReleased?: true
  /** True when the lead turn ended and only background shells/monitors hold `working`. */
  monitoring?: boolean
  /** Workspace/worktree ID that owns this pane, used to scope maintenance per repo. */
  worktreeId?: string
  /** True when relayed from a remote SSH host (does not touch this machine's local git stores). */
  isRemoteHost?: boolean
}

export class AgentAwakeStatusLease {
  private statuses = new Map<string, AgentAwakeStatus>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private timerExpiresAt: number | null = null

  constructor(
    private readonly now: () => number,
    private readonly onExpiry: () => void
  ) {}

  replace(statuses: AgentAwakeStatus[]): void {
    this.statuses = new Map(
      statuses
        .filter((status) => this.isEligible(status, this.now()))
        .map((status) => [status.paneKey, status])
    )
    this.scheduleNextExpiry()
  }

  /** Returns whether the renewed row is currently wake-eligible. */
  renew(status: AgentAwakeStatus): boolean {
    this.statuses.delete(status.paneKey)
    const now = this.now()
    if (!this.isEligible(status, now)) {
      return false
    }
    this.statuses.set(status.paneKey, status)
    if (!status.untilReleased) {
      this.scheduleAt(status.receivedAt + AGENT_AWAKE_STATUS_STALE_AFTER_MS, now)
    }
    return true
  }

  remove(paneKey: string): void {
    this.statuses.delete(paneKey)
  }

  countEligible(): number {
    const now = this.now()
    let count = 0
    for (const status of this.statuses.values()) {
      if (this.isEligible(status, now)) {
        count += 1
      }
    }
    return count
  }

  /** Worktree IDs of recently active, non-monitoring local panes (undefined means unscoped). */
  listActiveMaintenanceWorktreeIds(
    maxAgeMs = AGENT_MAINTENANCE_ACTIVE_AFTER_MS
  ): (string | undefined)[] {
    const now = this.now()
    const worktreeIds: (string | undefined)[] = []
    for (const status of this.statuses.values()) {
      if (
        status.observedInCurrentRuntime &&
        status.state === 'working' &&
        status.monitoring !== true &&
        status.isRemoteHost !== true &&
        Number.isFinite(status.receivedAt) &&
        now - status.receivedAt <= maxAgeMs
      ) {
        worktreeIds.push(status.worktreeId)
      }
    }
    return worktreeIds
  }

  dispose(): void {
    this.clearTimer()
  }

  private isEligible(status: AgentAwakeStatus, now: number): boolean {
    return (
      status.observedInCurrentRuntime &&
      status.state === 'working' &&
      (status.untilReleased === true ||
        (Number.isFinite(status.receivedAt) &&
          now - status.receivedAt <= AGENT_AWAKE_STATUS_STALE_AFTER_MS))
    )
  }

  private scheduleNextExpiry(): void {
    this.clearTimer()
    const now = this.now()
    let earliestExpiry: number | null = null
    for (const status of this.statuses.values()) {
      if (status.untilReleased || !this.isEligible(status, now)) {
        continue
      }
      const expiry = status.receivedAt + AGENT_AWAKE_STATUS_STALE_AFTER_MS
      const nextCheckAt = expiry === now ? now + 1 : expiry
      earliestExpiry = earliestExpiry === null ? nextCheckAt : Math.min(earliestExpiry, nextCheckAt)
    }
    if (earliestExpiry !== null) {
      this.scheduleAt(earliestExpiry, now)
    }
  }

  private scheduleAt(expiry: number, now: number): void {
    if (
      expiry <= now ||
      (this.timer !== null && this.timerExpiresAt !== null && this.timerExpiresAt <= expiry)
    ) {
      return
    }
    this.clearTimer()
    this.timerExpiresAt = expiry
    this.timer = setTimeout(() => {
      this.timer = null
      this.timerExpiresAt = null
      this.scheduleNextExpiry()
      this.onExpiry()
    }, expiry - now)
    if (typeof this.timer.unref === 'function') {
      this.timer.unref()
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.timerExpiresAt = null
  }
}
