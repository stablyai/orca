import { app, powerMonitor } from 'electron'
import { fetchNudge, shouldApplyNudge } from './nudge-campaign'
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
        this.awaitingNudgeCheckOutcome = true
        this._setPendingUpdateNudgeId?.(nudge.id)
        this.sendToMainWindow('updater:clearDismissal')
        this.runBackgroundUpdateCheck(nudge.id)
      }
    } finally {
      this.nudgeCheckInFlight = false
    }
  }

  protected scheduleUpdateNudgeCheck(): void {
    if (this.nudgeCheckTimer) {
      clearTimeout(this.nudgeCheckTimer)
      this.nudgeCheckTimer = null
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
    // Keep polling nudge.json even when app updates are off so rollout flags and kill switches stay fresh.
    if (!this.nudgeCheckTimer) {
      this.scheduleUpdateNudgeCheck()
    }
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      return
    }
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
    void this.checkForUpdateNudge()
    const checkDailyOnWake = () => {
      void this.checkForUpdateNudge()
      if (!this.areBackgroundUpdateChecksEnabled()) {
        return
      }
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
      }
    }
    powerMonitor.on('resume', checkDailyOnWake)
    app.on('browser-window-focus', checkDailyOnWake)
    this.armAutomaticUpdateSchedules(options)
  }

  protected applyTeamPolicyUpdateChange(next: TeamUpdatePolicy | undefined): void {
    if (isTeamUpdatesDisabled(next, app.getVersion())) {
      this.clearAutomaticUpdateTimers()
      this.cancelInFlightBackgroundUpdateCheck({ includeUserInitiated: true })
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
      this.cancelInFlightBackgroundUpdateCheck()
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
    const manualPinned = this.manualPinnedOfferVersion
    this.manualPinnedOfferVersion = null
    if (
      manualPinned !== null &&
      this.currentStatus.state === 'available' &&
      this.currentStatus.version === manualPinned
    ) {
      // A chosen build offered for manual install owns no feed; only its offer is cleared.
      this.clearAvailableUpdateContext()
      this.sendStatus({ state: 'idle' })
      return
    }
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
