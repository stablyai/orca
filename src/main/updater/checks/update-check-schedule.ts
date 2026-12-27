import { monotonicNow } from '#shared/concurrency/deadline-settle-notifier'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  MAX_AUTO_UPDATE_RETRY_INTERVAL_MS,
  TEAM_POLICY_CHECK_RETRY_MS
} from '../lifecycle/updater-state'

/** How long until the daily check is due; a last check in the future counts from when it is first seen. */
export class DailyUpdateCheckSchedule {
  private rollback: { lastCheckAt: number; wall: number; elapsed: number } | undefined

  remainingMs(lastCheckAt: number | null): number {
    const now = Date.now()
    const elapsedNow = monotonicNow()
    if (lastCheckAt !== this.rollback?.lastCheckAt) {
      this.rollback =
        lastCheckAt !== null && lastCheckAt > now
          ? { lastCheckAt, wall: now, elapsed: elapsedNow }
          : undefined
    }
    if (lastCheckAt === null) {
      return 0
    }
    const rollback = this.rollback
    // Wall time covers suspend when the monotonic clock pauses.
    const ageMs = rollback
      ? Math.max(now - rollback.wall, elapsedNow - rollback.elapsed)
      : now - lastCheckAt
    return Math.max(0, AUTO_UPDATE_CHECK_INTERVAL_MS - ageMs)
  }
}

/** The timer for the next automatic check, and how far failures have pushed it back. */
export class UpdateCheckSchedule {
  private teamPolicyCheckPending = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private consecutiveRetries = 0

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      runBackgroundCheck: () => boolean
    }
  ) {}

  get isArmed(): boolean {
    return this.timer !== null
  }

  get isTeamPolicyCheckPending(): boolean {
    return this.teamPolicyCheckPending
  }

  /** Keeps retries short until a check has run under the changed team policy. */
  markTeamPolicyCheckPending(): void {
    this.teamPolicyCheckPending = true
  }

  clearTeamPolicyCheckPending(): void {
    this.teamPolicyCheckPending = false
  }

  scheduleIn(delayMs: number): void {
    if (!this.updater.settings.areBackgroundChecksEnabled()) {
      this.clear()
      return
    }
    let effectiveDelayMs = delayMs
    // The retry constant identifies all retry-cadence callers, keeping backoff centralized.
    if (delayMs === AUTO_UPDATE_RETRY_INTERVAL_MS) {
      effectiveDelayMs = Math.min(
        AUTO_UPDATE_RETRY_INTERVAL_MS * 2 ** this.consecutiveRetries,
        MAX_AUTO_UPDATE_RETRY_INTERVAL_MS
      )
      this.consecutiveRetries += 1
    }
    if (this.teamPolicyCheckPending) {
      effectiveDelayMs = Math.min(effectiveDelayMs, TEAM_POLICY_CHECK_RETRY_MS)
    }
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = setTimeout(() => {
      // Long-running apps need main-process timers independent of renderer/relaunch lifetime.
      if (!this.updater.runBackgroundCheck()) {
        // Deferred checks have no outcome handler; re-arm here or automatic checks stop forever.
        this.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
      }
    }, effectiveDelayMs)
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  recordCompletedCheck(): void {
    this.consecutiveRetries = 0
    this.updater.settings.saveLastCheckAt()
  }
}
