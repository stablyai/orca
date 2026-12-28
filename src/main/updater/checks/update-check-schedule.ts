import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  MAX_AUTO_UPDATE_RETRY_INTERVAL_MS,
  TEAM_POLICY_CHECK_RETRY_MS
} from '../lifecycle/updater-state'

/** A last check in the future means the clock moved back, so it is due now and the next result replaces it. */
export function dailyCheckDelayMs(lastCheckAt: number | null): number {
  const ageMs = lastCheckAt === null ? Number.POSITIVE_INFINITY : Date.now() - lastCheckAt
  return ageMs < 0 ? 0 : Math.max(0, AUTO_UPDATE_CHECK_INTERVAL_MS - ageMs)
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
