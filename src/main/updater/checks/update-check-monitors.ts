import { app, powerMonitor } from 'electron'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  NUDGE_ACTIVATION_COOLDOWN_MS,
  NUDGE_POLL_INTERVAL_MS,
  TEAM_POLICY_CHECK_RETRY_MS
} from '../lifecycle/updater-state'
import { fetchNudge, shouldApplyNudge } from '../nudges/nudge-campaign'
import type { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'
import { isTeamUpdatesDisabled, type TeamUpdatePolicy } from '../releases/updater-release-policy'
import type { UpdateCheckResults } from './update-check-results'
import type { UpdateCheckRun } from './update-check-run'
import type { UpdateCheckSchedule } from './update-check-schedule'
import type { UpdateChecks } from './update-checks'

/** What makes Orca check by itself: the daily timer, wake and focus, nudges and policy changes. */
export class UpdateCheckMonitors {
  private nudgeCheckTimer: ReturnType<typeof setTimeout> | null = null
  private nudgeCheckInFlight = false
  private lastNudgeCheckAt = 0

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      schedule: UpdateCheckSchedule
      results: UpdateCheckResults
      checks: UpdateChecks
      teamRules: TeamUpdateRules
      nudges: UpdateNudgeCampaign
      invalidateActiveDownload?: () => void
    }
  ) {}

  private async checkForNudge(): Promise<void> {
    const { settings, status, checks, nudges } = this.updater
    if (!app.isPackaged) {
      return
    }
    if (this.nudgeCheckInFlight) {
      return
    }
    const now = Date.now()
    if (now - this.lastNudgeCheckAt < NUDGE_ACTIVATION_COOLDOWN_MS) {
      return
    }
    this.lastNudgeCheckAt = now
    this.nudgeCheckInFlight = true
    try {
      const nudge = await fetchNudge()
      if (!nudge || !settings.areBackgroundChecksEnabled()) {
        return
      }
      if (status.current.state === 'checking' || status.current.state === 'downloading') {
        return
      }
      const appVersion = app.getVersion()
      if (
        shouldApplyNudge({
          nudge,
          appVersion,
          pendingUpdateNudgeId: nudges.getPendingId(),
          dismissedUpdateNudgeId: nudges.getDismissedId()
        })
      ) {
        nudges.start(nudge.id)
        status.notifyWindow('updater:clearDismissal')
        checks.runInBackground(nudge.id)
      }
    } finally {
      this.nudgeCheckInFlight = false
    }
  }

  private scheduleNudgeCheck(): void {
    if (this.nudgeCheckTimer) {
      clearTimeout(this.nudgeCheckTimer)
      this.nudgeCheckTimer = null
    }
    this.nudgeCheckTimer = setTimeout(() => {
      void this.checkForNudge()
      this.scheduleNudgeCheck()
    }, NUDGE_POLL_INTERVAL_MS)
  }

  arm(options?: { lastUpdateCheckAt?: number | null; forceImmediate?: boolean }): void {
    const { settings, schedule, checks } = this.updater
    // Keep polling nudge.json even when app updates are off so rollout flags and kill switches stay fresh.
    if (!this.nudgeCheckTimer) {
      this.scheduleNudgeCheck()
    }
    if (!settings.areBackgroundChecksEnabled()) {
      schedule.clear()
      return
    }
    if (schedule.isArmed) {
      return
    }
    const lastCheck = options?.lastUpdateCheckAt ?? settings.lastCheckAt()
    const delay = schedule.nextCheckDelayMs(lastCheck)
    if (delay === 0 || options?.forceImmediate) {
      checks.runInBackground()
      schedule.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
    } else {
      schedule.scheduleIn(delay, { isRetry: false })
    }
  }

  start(options?: { lastUpdateCheckAt?: number | null; forceImmediate?: boolean }): void {
    const { settings, check, status, schedule, checks, nudges } = this.updater
    void this.checkForNudge()
    const checkDailyOnWake = () => {
      void this.checkForNudge()
      if (!settings.areBackgroundChecksEnabled()) {
        return
      }
      if (
        check.launchPending ||
        status.current.state === 'checking' ||
        status.current.state === 'downloading' ||
        (status.current.state === 'downloaded' &&
          !schedule.isTeamPolicyCheckPending &&
          !nudges.isAwaitingOutcome)
      ) {
        return
      }
      if (!schedule.isTeamPolicyCheckPending && schedule.isRetryBackoffActive()) {
        return
      }
      if (schedule.nextCheckDelayMs(settings.lastCheckAt()) === 0) {
        checks.runInBackground()
        schedule.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
      }
    }
    powerMonitor.on('resume', checkDailyOnWake)
    app.on('browser-window-focus', checkDailyOnWake)
    this.arm(options)
  }

  applyTeamPolicyChange(next: TeamUpdatePolicy | undefined): void {
    const { settings, status, schedule, results, checks, teamRules, invalidateActiveDownload } =
      this.updater
    if (isTeamUpdatesDisabled(next, app.getVersion())) {
      schedule.clear()
      results.cancelBackgroundCheck({ includeUserInitiated: true })
      invalidateActiveDownload?.()
      if (
        status.current.state === 'available' ||
        status.current.state === 'downloading' ||
        status.current.state === 'downloaded'
      ) {
        teamRules.hold(status.pendingInstallVersion(), false)
      }
      return
    }
    if (!settings.areBackgroundChecksEnabled()) {
      schedule.clear()
      results.cancelBackgroundCheck()
      return
    }
    if (!this.nudgeCheckTimer) {
      this.scheduleNudgeCheck()
    }
    schedule.markTeamPolicyCheckPending()
    if (!checks.runInBackground()) {
      schedule.scheduleIn(TEAM_POLICY_CHECK_RETRY_MS)
    }
  }
}
