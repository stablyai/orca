import { app, powerMonitor } from 'electron'
import { fetchNudge, shouldApplyNudge, type NudgeConfig } from './nudge-campaign'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  NUDGE_ACTIVATION_COOLDOWN_MS,
  NUDGE_POLL_INTERVAL_MS,
  TEAM_POLICY_CHECK_RETRY_MS
} from '../lifecycle/updater-state'
import { isTeamUpdatesDisabled, type TeamUpdatePolicy } from '../releases/updater-release-policy'
import { UpdaterBuildSelection } from '../releases/updater-build-selection'

export abstract class UpdaterNudge extends UpdaterBuildSelection {
  protected async checkForUpdateNudge(): Promise<void> {
    if (!app.isPackaged || !this.areBackgroundUpdateChecksEnabled()) {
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
      if (!nudge || !this.areBackgroundUpdateChecksEnabled()) {
        return
      }
      if (this.currentStatus.state === 'checking' || this.currentStatus.state === 'downloading') {
        return
      }
      const appVersion = app.getVersion()
      const pendingUpdateNudgeId = this._getPendingUpdateNudgeId?.() ?? null
      const dismissedUpdateNudgeId = this._getDismissedUpdateNudgeId?.() ?? null
      if (
        shouldApplyNudge({
          nudge,
          appVersion,
          pendingUpdateNudgeId,
          dismissedUpdateNudgeId
        })
      ) {
        this.applyUpdateNudge(nudge)
      }
    } finally {
      this.nudgeCheckInFlight = false
    }
  }

  /**
   * Commits a nudge campaign only once its check has started; a refresh replays it on settle.
   * A campaign whose check cannot start stays uncommitted, so the next nudge poll retries it.
   */
  protected applyUpdateNudge(nudge: NudgeConfig): void {
    if (this.pendingOfferRefresh) {
      // Left uncommitted while a stuck check fences native; the next nudge poll retries it.
      if (!this.rejectWhileNativeCheckStuck(false)) {
        this.deferBackgroundCheckUntilRefreshSettles(nudge)
      }
      return
    }
    // A replay re-judges the campaign: checks may be off now, or it was handled meanwhile.
    if (
      !this.areBackgroundUpdateChecksEnabled() ||
      !shouldApplyNudge({
        nudge,
        appVersion: app.getVersion(),
        pendingUpdateNudgeId: this._getPendingUpdateNudgeId?.() ?? null,
        dismissedUpdateNudgeId: this._getDismissedUpdateNudgeId?.() ?? null
      })
    ) {
      return
    }
    if (!this.runBackgroundUpdateCheck(nudge.id)) {
      return
    }
    // The check's outcome arrives asynchronously, after these are committed.
    this.awaitingNudgeCheckOutcome = true
    this._setPendingUpdateNudgeId?.(nudge.id)
    this.sendToMainWindow('updater:clearDismissal')
  }

  protected scheduleUpdateNudgeCheck(): void {
    if (this.nudgeCheckTimer) {
      clearTimeout(this.nudgeCheckTimer)
      this.nudgeCheckTimer = null
    }
    if (!this.areBackgroundUpdateChecksEnabled()) {
      return
    }
    this.nudgeCheckTimer = setTimeout(() => {
      void this.checkForUpdateNudge()
      this.scheduleUpdateNudgeCheck()
    }, NUDGE_POLL_INTERVAL_MS)
  }

  protected armAutomaticUpdateSchedules(options?: {
    lastUpdateCheckAt?: number | null
    forceImmediate?: boolean
  }): void {
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      return
    }
    if (!this.nudgeCheckTimer) {
      this.scheduleUpdateNudgeCheck()
    }
    // Re-enabling checks resumes probing an offer that stayed on screen while they were off.
    this.syncPendingOfferProbe()
    if (this.autoUpdateCheckTimer) {
      return
    }
    const lastCheck = options?.lastUpdateCheckAt ?? this._getLastUpdateCheckAt?.() ?? null
    const msSince = lastCheck === null ? Number.POSITIVE_INFINITY : Date.now() - lastCheck
    if (msSince >= AUTO_UPDATE_CHECK_INTERVAL_MS || options?.forceImmediate) {
      this.runBackgroundUpdateCheck()
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    } else {
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS - msSince)
    }
  }

  protected startAutomaticUpdateMonitors(options?: {
    lastUpdateCheckAt?: number | null
    forceImmediate?: boolean
  }): void {
    if (this.areBackgroundUpdateChecksEnabled()) {
      void this.checkForUpdateNudge()
    }
    const checkDailyOnWake = () => {
      if (!this.areBackgroundUpdateChecksEnabled()) {
        return
      }
      void this.checkForUpdateNudge()
      if (
        this.backgroundCheckLaunchPending ||
        this.currentStatus.state === 'checking' ||
        this.currentStatus.state === 'downloading'
      ) {
        return
      }
      const lastCheck = this._getLastUpdateCheckAt?.() ?? null
      const msSince = lastCheck === null ? Number.POSITIVE_INFINITY : Date.now() - lastCheck
      if (msSince >= AUTO_UPDATE_CHECK_INTERVAL_MS) {
        this.runBackgroundUpdateCheck()
        this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
        return
      }
      // Timers can lag across sleep; an overdue unacted offer refreshes on the first focus or wake.
      this.probePendingOfferIfDue()
    }
    powerMonitor.on('resume', checkDailyOnWake)
    app.on('browser-window-focus', checkDailyOnWake)
    this.armAutomaticUpdateSchedules(options)
  }

  protected applyTeamPolicyUpdateChange(next: TeamUpdatePolicy | undefined): void {
    if (isTeamUpdatesDisabled(next, app.getVersion())) {
      this.clearAutomaticUpdateTimers()
      if (
        this.currentStatus.state === 'available' ||
        this.currentStatus.state === 'downloading' ||
        this.currentStatus.state === 'downloaded'
      ) {
        this.holdUpdateForTeamPolicy(this.getPendingInstallVersion(), false)
      }
      return
    }
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      return
    }
    if (!this.nudgeCheckTimer) {
      this.scheduleUpdateNudgeCheck()
    }
    this.teamPolicyCheckPending = true
    if (!this.runBackgroundUpdateCheck()) {
      this.scheduleAutomaticUpdateCheck(TEAM_POLICY_CHECK_RETRY_MS)
    }
  }

  protected dismissNudge(): void {
    const pendingId = this.activeUpdateNudgeId ?? this._getPendingUpdateNudgeId?.() ?? null
    if (pendingId) {
      this._setDismissedUpdateNudgeId?.(pendingId)
      this.clearPendingUpdateNudge()
    }
  }

  /** Abandon only an unacted local/pinned update and restore the release feed. */
  protected dismissAvailableUpdate(): void {
    if (this.activeUpdateSource === 'release' && !this.isPinnedBuildActive) {
      return
    }
    if (this.localBuildSelectionInProgress || this.pinnedBuildSelectionInProgress) {
      return
    }
    // Downloading/downloaded cards still own the pinned feed and downgrade permission.
    if (this.currentStatus.state !== 'available') {
      return
    }
    this.clearAvailableUpdateContext()
    this.restoreReleaseUpdateSource()
    // Clear available status or Retry could download the abandoned version from the restored feed.
    this.sendStatus({ state: 'idle' })
  }
}
