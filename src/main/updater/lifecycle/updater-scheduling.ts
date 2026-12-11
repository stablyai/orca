import { app } from 'electron'
import { isMacInstallRequested } from '../mac-install/updater-mac-install'
import { withUpdaterSpan } from '../../observability/instrumentation'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  isPendingTeamRestart,
  MAX_AUTO_UPDATE_RETRY_INTERVAL_MS,
  TEAM_POLICY_CHECK_RETRY_MS
} from './updater-state'
import { UpdaterCheckFailure } from './updater-check-failure'
import { getDelayedUpdateWakeDelayMs } from '../releases/updater-release-delay'
import { compareVersions } from '../releases/updater-fallback'
import { normalizeTagToVersion } from '../releases/updater-prerelease-feed'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'

export abstract class UpdaterScheduling extends UpdaterCheckFailure {
  protected getAutomaticRetryInterval(): number {
    return AUTO_UPDATE_RETRY_INTERVAL_MS
  }

  protected scheduleAutomaticUpdateCheck(delayMs: number): void {
    if (!this.areBackgroundUpdateChecksEnabled()) {
      this.clearAutomaticUpdateTimers()
      return
    }
    let effectiveDelayMs = delayMs
    // The retry constant identifies all retry-cadence callers, keeping backoff centralized.
    if (delayMs === AUTO_UPDATE_RETRY_INTERVAL_MS) {
      effectiveDelayMs = Math.min(
        AUTO_UPDATE_RETRY_INTERVAL_MS * 2 ** this.consecutiveAutomaticRetrySchedules,
        MAX_AUTO_UPDATE_RETRY_INTERVAL_MS
      )
      this.consecutiveAutomaticRetrySchedules += 1
    }
    if (this.teamPolicyCheckPending) {
      effectiveDelayMs = Math.min(effectiveDelayMs, TEAM_POLICY_CHECK_RETRY_MS)
    }
    if (this.autoUpdateCheckTimer) {
      clearTimeout(this.autoUpdateCheckTimer)
    }
    this.autoUpdateCheckTimer = setTimeout(() => {
      // Long-running apps need main-process timers independent of renderer/relaunch lifetime.
      if (!this.runBackgroundUpdateCheck()) {
        // Deferred checks have no outcome handler; re-arm here or automatic checks stop forever.
        this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
      }
    }, effectiveDelayMs)
  }

  protected recordCompletedUpdateCheck(): void {
    this.consecutiveAutomaticRetrySchedules = 0
    this.persistLastUpdateCheckAt?.(Date.now())
  }

  /** Returns false when the check was deferred instead of launched, so timer-driven callers can re-arm. */
  protected runBackgroundUpdateCheck(
    nudgeId: string | null = this.getPersistedPendingUpdateNudgeId()
  ): boolean {
    if (!this.areBackgroundUpdateChecksEnabled()) {
      return false
    }
    if (
      this.pendingQuitAndInstallTimer ||
      this.quitAndInstallInProgress ||
      isMacInstallRequested()
    ) {
      return false
    }
    if (
      this.localBuildSelectionInProgress ||
      this.pinnedBuildSelectionInProgress ||
      this.backgroundCheckLaunchPending ||
      this.currentStatus.state === 'checking' ||
      this.macInstallerStagingVersion !== null ||
      this.currentStatus.state === 'downloading' ||
      (isPendingTeamRestart(this.currentStatus) && !this.teamPolicyCheckPending)
    ) {
      return false
    }
    // An idle pin owns the feed until it becomes disallowed by an active team policy.
    if (
      (this.activeUpdateSource !== 'release' || this.isPinnedBuildActive) &&
      !this.holdUpdateForTeamPolicy(this.getPendingInstallVersion(), false)
    ) {
      return false
    }
    if (!app.isPackaged) {
      this.sendStatus({ state: 'not-available' })
      return false
    }
    this.teamPolicyCheckPending = false
    // Set the campaign before events; persist its ID so the card remains dismissible after relaunch.
    this.activeUpdateNudgeId = nudgeId
    // Track launch before delayed checking events so rapid focus/resume cannot start duplicates.
    this.backgroundCheckLaunchPending = true
    this.backgroundCheckPromotedToUserInitiated = false
    const attemptId = this.beginUpdateCheckAttempt()
    const autoUpdater = this.getAutoUpdater()
    const launch = (): Promise<unknown> | undefined => {
      if (
        this.pendingQuitAndInstallTimer ||
        this.quitAndInstallInProgress ||
        isMacInstallRequested()
      ) {
        return undefined
      }
      if (!this.isActiveUpdateCheckAttempt(attemptId)) {
        return undefined
      }
      if (
        this.isTeamUpdatesDisabled() ||
        (!this.areBackgroundUpdateChecksEnabled() && !this.backgroundCheckPromotedToUserInitiated)
      ) {
        this.cancelInFlightBackgroundUpdateCheck({
          includeUserInitiated: this.isTeamUpdatesDisabled()
        })
        return undefined
      }
      this.markUpdateCheckLaunched(attemptId)
      return autoUpdater.checkForUpdates()
    }
    const run = this.pinDefaultReleaseFeed().then((preflightResult) =>
      preflightResult === 'not-available' ? this.settleHeldUpdateCheck(attemptId) : launch()
    )
    void Promise.resolve(run)
      .then(() => this.handleSettledUpdateCheckPromise(attemptId))
      .catch((err) => {
        if (!this.isActiveUpdateCheckAttempt(attemptId)) {
          return
        }
        const wasUserInitiated = this.getSettledCheckUserInitiated()
        this.backgroundCheckLaunchPending = false
        this.backgroundCheckPromotedToUserInitiated = false
        if (wasUserInitiated) {
          this.userInitiatedCheck = false
        }
        void this.sendCheckFailureStatus(
          String(err?.message ?? err),
          wasUserInitiated,
          'promise',
          err
        )
      })
    return true
  }

  /** Settles a check the release feed resolved without launching electron-updater (update delay). */
  protected settleHeldUpdateCheck(attemptId: number): void {
    if (!this.isActiveUpdateCheckAttempt(attemptId)) {
      return
    }
    const userInitiated = this.getSettledCheckUserInitiated()
    this.finishActiveUpdateCheckAttempt()
    this.clearBackgroundCheckLaunchPending()
    this.backgroundCheckPromotedToUserInitiated = false
    this.userInitiatedCheck = false
    const preserveAvailableUpdate =
      this.currentStatus.state === 'available' ||
      this.currentStatus.state === 'downloading' ||
      this.currentStatus.state === 'downloaded'
    this.completeSilentUpdateCheck(userInitiated, { preserveAvailableUpdate })
    this.scheduleCheckWhenDelayedUpdateClears()
    if (preserveAvailableUpdate) {
      return
    }
    this.sendSettledCheckStatus({ state: 'not-available', userInitiated })
  }

  /** Offer a held release when it clears instead of up to a day later. */
  private scheduleCheckWhenDelayedUpdateClears(): void {
    if (!this.delayedUpdate) {
      return
    }
    const wakeMs = getDelayedUpdateWakeDelayMs(this.delayedUpdate, Date.now())
    if (wakeMs !== null) {
      this.scheduleAutomaticUpdateCheck(wakeMs)
    }
  }

  protected checkForUpdatesInBackground(): void {
    // This span measures launch, not check outcome; dashboards must filter updater.outcome=launched.
    void withUpdaterSpan({ stage: 'check' }, async (span) => {
      span.setAttribute('updater.outcome', 'launched')
      this.runBackgroundUpdateCheck()
    })
  }

  protected enablePrereleaseManifestChecks(): void {
    this.getAutoUpdater().allowPrerelease = true
  }

  protected enableIncludePrerelease(): void {
    if (this.includePrereleaseActive) {
      return
    }
    // Allow prerelease manifests on the probed generic feed; native GitHub may select cancelled RCs without assets.
    this.enablePrereleaseManifestChecks()
    this.includePrereleaseActive = true
  }

  // Every release pin passes its own tag first (newest, last-good or stable fallback).
  protected override pinTeamApprovedReleaseFeed(
    url: string,
    policy: TeamUpdatePolicy | undefined,
    tags: readonly string[]
  ): void {
    super.pinTeamApprovedReleaseFeed(url, policy, tags)
    // A menu check has already replaced a chosen build's manual offer with "checking"; a
    // background check leaves it shown, so it stays dismissable until something replaces it.
    if (
      this.currentStatus.state !== 'available' ||
      this.currentStatus.version !== this.manualPinnedOfferVersion
    ) {
      this.manualPinnedOfferVersion = null
    }
    const attemptId = this.activeUpdateCheckAttemptId
    this.pinnedReleaseFeed =
      attemptId === null || tags[0] === undefined ? null : { attemptId, tag: tags[0] }
  }

  protected override settleSilentUpdateCheck(
    attemptId: number,
    userInitiated: boolean | undefined
  ): void {
    if (!this.settleUnreplaceableAppImageCheck(attemptId, userInitiated)) {
      super.settleSilentUpdateCheck(attemptId, userInitiated)
    }
  }

  /**
   * An AppImage-marked copy without a replaceable $APPIMAGE gets no native result, so the silent
   * settle would report "not available". Offer the release this same check pinned instead, as an
   * update the user installs themselves; an older or equal pin falls through to "up to date".
   */
  private settleUnreplaceableAppImageCheck(
    attemptId: number,
    userInitiated: boolean | undefined
  ): boolean {
    const pinned = this.pinnedReleaseFeed
    if (
      !this.appImageUpdateTargetMissing ||
      pinned?.attemptId !== attemptId ||
      !this.isActiveUpdateCheckAttempt(attemptId) ||
      this.updateAvailableEventPendingAttemptId === attemptId ||
      (this.currentStatus.state !== 'checking' && !this.backgroundCheckLaunchPending)
    ) {
      return false
    }
    const version = normalizeTagToVersion(pinned.tag)
    if (compareVersions(version, app.getVersion()) <= 0) {
      return false
    }
    this.finishActiveUpdateCheckAttempt()
    this.clearBackgroundCheckLaunchPending()
    this.backgroundCheckPromotedToUserInitiated = false
    this.userInitiatedCheck = false
    const shortRetry = this.consumeSilentCheckShortRetryReason()
    if (shortRetry) {
      // A last-good pin is a release transition; keep probing for the newest release.
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
    } else {
      this.recordCompletedUpdateCheck()
      if (!userInitiated) {
        this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
      }
    }
    this.availableVersion = version
    this.availableReleaseUrl = null
    this.publishUpdateOffer(
      {
        state: 'available',
        version,
        changelog: null,
        externallyManaged: true,
        externallyManagedReason: 'appimage-not-replaceable'
      },
      { eligible: !shortRetry, backgroundCheck: !userInitiated }
    )
    return true
  }

  protected abstract publishUpdateOffer(
    status: UpdateStatus,
    options: { eligible: boolean; backgroundCheck: boolean }
  ): void
}
