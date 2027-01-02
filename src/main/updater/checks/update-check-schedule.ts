import { app } from 'electron'
import {
  AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS,
  nextAutoUpdateCheckDelayMs
} from '#shared/updater/automatic-update-mode'
import type { AvailableUpdate } from '../lifecycle/available-update'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  MAX_AUTO_UPDATE_RETRY_INTERVAL_MS,
  TEAM_POLICY_CHECK_RETRY_MS
} from '../lifecycle/updater-state'
import { usesLatestStableFastPath } from '../releases/resolve-default-release-feed'
import type { UpdateFeed } from '../releases/update-feed'
import { releaseSelectionPolicy } from '../releases/updater-release-policy'

/** The timer for the next automatic check, and how far failures have pushed it back. */
export class UpdateCheckSchedule {
  private teamPolicyCheckPending = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private consecutiveRetries = 0
  private nextRetryAt: number | null = null

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      available: AvailableUpdate
      status: UpdateStatusPublisher
      runBackgroundCheck: () => void
    }
  ) {}

  get isArmed(): boolean {
    return this.timer !== null
  }

  get isTeamPolicyCheckPending(): boolean {
    return this.teamPolicyCheckPending
  }

  routineCheckIntervalMs(): number {
    const { settings, feed, available, status } = this.updater
    if (status.current.state === 'available' || available.version !== null) {
      return AUTO_UPDATE_CHECK_INTERVAL_MS
    }
    const policy = releaseSelectionPolicy({
      team: settings.teamPolicy(),
      variant: 'default',
      version: app.getVersion(),
      includePrerelease: feed.includePrerelease,
      memberChannel: settings.memberChannel(),
      ignoreDelay: false,
      getUpdateDelayDays: settings.updateDelayDays
    })
    return usesLatestStableFastPath(policy)
      ? AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS
      : AUTO_UPDATE_CHECK_INTERVAL_MS
  }

  /** A last check in the future means the clock moved back, so it is due now and the next result replaces it. */
  nextCheckDelayMs(lastCheckAt: number | null, now: number = Date.now()): number {
    return nextAutoUpdateCheckDelayMs(lastCheckAt, now, this.routineCheckIntervalMs())
  }

  /** True while a failure retry backoff deadline is still in the future. */
  isRetryBackoffActive(now: number = Date.now()): boolean {
    if (this.nextRetryAt === null) {
      return false
    }
    if (now >= this.nextRetryAt || this.nextRetryAt - now > MAX_AUTO_UPDATE_RETRY_INTERVAL_MS) {
      this.nextRetryAt = null
      return false
    }
    return true
  }

  /** Keeps retries short until a check has run under the changed team policy. */
  markTeamPolicyCheckPending(): void {
    this.teamPolicyCheckPending = true
    this.nextRetryAt = null
  }

  clearTeamPolicyCheckPending(): void {
    this.teamPolicyCheckPending = false
  }

  scheduleIn(delayMs: number, options?: { isRetry?: boolean; isRoutine?: boolean }): void {
    if (!this.updater.settings.areBackgroundChecksEnabled()) {
      this.clear()
      return
    }
    let effectiveDelayMs = delayMs
    // The retry constant identifies all retry-cadence callers, keeping backoff centralized.
    const isRetrySchedule = options?.isRetry ?? delayMs === AUTO_UPDATE_RETRY_INTERVAL_MS
    if (isRetrySchedule) {
      effectiveDelayMs = Math.min(
        AUTO_UPDATE_RETRY_INTERVAL_MS * 2 ** this.consecutiveRetries,
        MAX_AUTO_UPDATE_RETRY_INTERVAL_MS
      )
      this.consecutiveRetries += 1
    } else if (delayMs === AUTO_UPDATE_CHECK_INTERVAL_MS && options?.isRoutine !== false) {
      effectiveDelayMs = this.routineCheckIntervalMs()
    }
    const isRoutine =
      !this.teamPolicyCheckPending &&
      options?.isRoutine !== false &&
      (options?.isRetry === false || delayMs === AUTO_UPDATE_CHECK_INTERVAL_MS)
    if (this.teamPolicyCheckPending) {
      effectiveDelayMs = Math.min(effectiveDelayMs, TEAM_POLICY_CHECK_RETRY_MS)
    }
    this.nextRetryAt =
      isRetrySchedule && !this.teamPolicyCheckPending ? Date.now() + effectiveDelayMs : null
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = setTimeout(() => {
      this.timer = null
      this.nextRetryAt = null
      // An answer, offer or setting since this was armed can have moved the next check later.
      const waitMs = isRoutine ? this.nextCheckDelayMs(this.updater.settings.lastCheckAt()) : 0
      if (waitMs > 0) {
        this.scheduleIn(waitMs, { isRetry: false })
        return
      }
      // Long-running apps need main-process timers independent of renderer/relaunch lifetime.
      this.updater.runBackgroundCheck()
      // Deferred checks and checks claimed by the user may leave the schedule untouched.
      if (!this.isArmed) {
        this.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
      }
    }, effectiveDelayMs)
  }

  clear(): void {
    this.nextRetryAt = null
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  recordCompletedCheck(): void {
    this.consecutiveRetries = 0
    this.nextRetryAt = null
    this.updater.settings.saveLastCheckAt()
  }
}
