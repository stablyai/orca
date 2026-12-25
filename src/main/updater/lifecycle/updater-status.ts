import { app } from 'electron'
import { loadElectronAutoUpdater, type ElectronAutoUpdater } from '../electron-updater-loader'
import { statusesEqual } from '../releases/updater-fallback'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { UpdaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { isTeamUpdatesDisabled, requiredMinimumVersion } from '../releases/updater-release-policy'
import { UpdateCheckAttempts } from './update-check-attempts'
import { UpdaterState as BaseUpdaterState } from './updater-state'
import { isMacInstallerReady } from '../mac-install/updater-mac-install'

export abstract class UpdaterStatus extends BaseUpdaterState {
  protected readonly checkAttempts = new UpdateCheckAttempts(() => this.handleStalledUpdateCheck())

  protected isTeamUpdatesDisabled(): boolean {
    return isTeamUpdatesDisabled(this.getTeamUpdatePolicy?.(), app.getVersion())
  }

  protected getEffectiveAutomaticUpdateMode(): AutomaticUpdateMode {
    const team = this.getTeamUpdatePolicy?.()
    const currentVersion = app.getVersion()
    if (isTeamUpdatesDisabled(team, currentVersion)) {
      return 'off'
    }
    const localMode =
      this.getAutomaticUpdateMode?.() ?? (this.getAutomaticUpdates?.() ? 'auto' : 'notify')
    if (
      localMode === 'off' &&
      (team?.forceUpdates === true || requiredMinimumVersion(team, currentVersion) !== undefined)
    ) {
      return 'notify'
    }
    return localMode
  }

  protected areBackgroundUpdateChecksEnabled(): boolean {
    return this.getEffectiveAutomaticUpdateMode() !== 'off'
  }

  protected isAutomaticDownloadAndInstallEnabled(): boolean {
    return this.getEffectiveAutomaticUpdateMode() === 'auto'
  }

  protected clearAutomaticUpdateTimers(): void {
    if (this.autoUpdateCheckTimer) {
      clearTimeout(this.autoUpdateCheckTimer)
      this.autoUpdateCheckTimer = null
    }
  }

  protected cancelInFlightBackgroundUpdateCheck(options?: {
    includeUserInitiated?: boolean
  }): void {
    // Local and pinned jumps settle through their own handlers, which also restore the release feed.
    if (
      this.activeUpdateSource !== 'release' ||
      this.isPinnedBuildActive ||
      this.localBuildSelectionInProgress ||
      this.pinnedBuildSelectionInProgress
    ) {
      return
    }
    const includeUserInitiated = options?.includeUserInitiated === true
    // The checking status keeps a manual check's ownership after its result event clears userInitiatedCheck.
    const isUserInitiated =
      this.userInitiatedCheck ||
      this.backgroundCheckPromotedToUserInitiated ||
      (this.currentStatus.state === 'checking' && this.currentStatus.userInitiated === true)
    if (isUserInitiated && !includeUserInitiated) {
      return
    }
    if (
      this.checkAttempts.activeId === null &&
      !this.backgroundCheckLaunchPending &&
      this.currentStatus.state !== 'checking'
    ) {
      return
    }
    this.checkAttempts.finish()
    this.backgroundCheckLaunchPending = false
    this.backgroundCheckPromotedToUserInitiated = false
    if (this.nudgeCampaign.isAwaitingOutcome) {
      this.nudgeCampaign.deferUntilRetry()
    }
    if (includeUserInitiated) {
      this.userInitiatedCheck = false
    }
    if (this.currentStatus.state === 'checking') {
      this.sendStatus({ state: 'idle' })
    }
  }
  protected getAutoUpdater(): ElectronAutoUpdater {
    if (!this.autoUpdater) {
      this.autoUpdater = loadElectronAutoUpdater()
    }
    return this.autoUpdater
  }

  protected clearAvailableUpdateContext(): void {
    this.availableVersion = null
    this.availableReleaseUrl = null
    this.automaticDownloadOfferVersion = null
    this.automaticDownloadVersion = null
  }

  protected closeLocalBuildFeed(): void {
    const feed = this.activeLocalBuildFeed
    this.activeLocalBuildFeed = null
    if (feed) {
      void feed.close()
    }
  }

  protected restoreReleaseUpdateSource(): void {
    this.closeLocalBuildFeed()
    this.activeUpdateSource = 'release'
    this.isPinnedBuildActive = false
    if (this.autoUpdater) {
      this.autoUpdater.allowDowngrade = false
      this.autoUpdater.disableDifferentialDownload = false
      // Pinned jumps enable prereleases; restore the routine channel or future checks silently opt into RC.
      this.autoUpdater.allowPrerelease = this.includePrereleaseActive
    }
  }

  protected sendLocalBuildErrorAndRestore(
    failure: string | UpdaterCodedMessage,
    userInitiated?: boolean
  ): void {
    const coded = typeof failure === 'string' ? { message: failure } : failure
    this.clearAvailableUpdateContext()
    if (
      this.currentStatus.state !== 'error' ||
      this.currentStatus.message !== coded.message ||
      this.currentStatus.userInitiated !== userInitiated ||
      this.currentStatus.source !== 'local'
    ) {
      this.sendStatus({ state: 'error', ...coded, userInitiated, source: 'local' })
    }
    this.restoreReleaseUpdateSource()
  }

  protected clearPublishingWindowLastGoodCheck(): void {
    this.publishingWindowLastGoodCheck = null
  }

  protected getPublishingWindowLastGoodCheck(): { lastGoodTag: string } | null {
    return this.publishingWindowLastGoodCheck
  }

  private decorateStatusWithDelayedUpdate(status: UpdateStatus): UpdateStatus {
    if (status.state !== 'not-available' || !this.delayedUpdate || status.delayedUpdate) {
      return status
    }
    return { ...status, delayedUpdate: this.delayedUpdate }
  }

  protected canInstallOnNormalQuit(version: string): boolean {
    return (
      process.platform === 'darwin' &&
      this.updateInstallMode === 'interactive' &&
      this.autoUpdater?.autoInstallOnAppQuit === true &&
      this.availableVersion === version &&
      isMacInstallerReady(version)
    )
  }

  /** `force` re-delivers a status the renderer must not miss even when it repeats the current one. */
  protected sendStatus(status: UpdateStatus, options?: { force?: boolean }): void {
    const pendingUserInitiatedCheckOptions = this.pendingUserInitiatedCheckAfterInFlight
    const shouldLaunchPendingUserInitiatedCheck =
      pendingUserInitiatedCheckOptions !== null &&
      (status.state === 'idle' ||
        status.state === 'not-available' ||
        status.state === 'available' ||
        status.state === 'error')
    this.nudgeCampaign.settleOutcome(status.state, this.publishingWindowLastGoodCheck !== null)

    const preparedStatus: UpdateStatus =
      status.state === 'downloaded' && this.canInstallOnNormalQuit(status.version)
        ? { ...status, installOnQuit: true }
        : status
    const sourcedStatus: UpdateStatus =
      this.activeUpdateSource === 'release'
        ? this.decorateStatusWithDelayedUpdate(preparedStatus)
        : { ...preparedStatus, source: this.activeUpdateSource }
    const decoratedStatus = this.nudgeCampaign.decorate(
      this.automaticDownloadVersion !== null &&
        'version' in sourcedStatus &&
        sourcedStatus.version === this.automaticDownloadVersion
        ? { ...sourcedStatus, automaticDownload: true }
        : sourcedStatus
    )

    if (status.state !== 'checking') {
      this.checkAttempts.finish()
    }

    if (
      status.state === 'idle' ||
      status.state === 'not-available' ||
      status.state === 'available' ||
      status.state === 'error'
    ) {
      this.clearPublishingWindowLastGoodCheck()
    }

    // Release the duplicate guard after the download-start transition.
    if (
      decoratedStatus.state === 'downloading' ||
      decoratedStatus.state === 'error' ||
      decoratedStatus.state === 'idle'
    ) {
      this.downloadInFlight = false
    }
    if (shouldLaunchPendingUserInitiatedCheck) {
      // Deliver forced status before a queued check starts the next cycle.
      if (options?.force) {
        this.currentStatus = decoratedStatus
        this.sendToMainWindow('updater:status', decoratedStatus)
      }
      this.launchPendingUserInitiatedCheckAfterInFlight(pendingUserInitiatedCheckOptions)
      return
    }
    if (!options?.force && statusesEqual(this.currentStatus, decoratedStatus)) {
      return
    }
    this.currentStatus = decoratedStatus
    this.sendToMainWindow('updater:status', decoratedStatus)
  }

  protected abstract handleStalledUpdateCheck(): void
  protected abstract launchPendingUserInitiatedCheckAfterInFlight(options: UpdateCheckOptions): void
  protected abstract checkForUpdatesFromMenu(options?: UpdateCheckOptions): void
}
