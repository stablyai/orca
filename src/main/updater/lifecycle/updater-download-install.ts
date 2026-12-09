import { app } from 'electron'
import {
  beginMacUpdateDownload,
  deferMacQuitUntilInstallerReady,
  isMacInstallRequested,
  setMacInstallPreflightInProgress
} from '../mac-install/updater-mac-install'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import {
  getExternallyManagedLinuxInstallReason,
  isAppImageWithoutUpdateTarget,
  type LinuxPackageType
} from '../linux-package/linux-update-package-type'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import {
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  MAC_DEFERRED_STAGING_TIMEOUT_MS,
  QUIT_AND_INSTALL_DELAY_MS
} from './updater-state'
import { UpdaterRequiredRestart } from './updater-required-restart'
import { prepareThisProcessShipItStaging } from '../mac-install/shipit-leftover-recovery'
import type { UpdateInstallTrigger } from './updater-state'

export abstract class UpdaterDownloadInstall extends UpdaterRequiredRestart {
  private macStagingTimer: ReturnType<typeof setTimeout> | null = null

  protected quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): void {
    if (
      this.localBuildSelectionInProgress ||
      this.pinnedBuildSelectionInProgress ||
      this.pendingQuitAndInstallTimer ||
      this.quitAndInstallInProgress ||
      isMacInstallRequested()
    ) {
      return
    }

    const version = this.getPendingInstallVersion()
    if (
      this.holdUpdateForTeamPolicy(version) ||
      this.refuseExternallyManagedLinuxUpdate('install', version)
    ) {
      this.sendToMainWindow('updater:quitAndInstallAborted')
      return
    }
    if (this.deferHeadlessServeInstall('install', version)) {
      return
    }
    // A queued check must not repoint the feed while native staging or installation is pending.
    this.finishActiveUpdateCheckAttempt()
    this.clearBackgroundCheckLaunchPending()
    if (
      !this.isMacStagingDeferredToInstall() &&
      deferMacQuitUntilInstallerReady(
        this.currentStatus,
        this.hasInstallableDownloadedVersion(),
        () => this.getPendingInstallVersion(),
        (status) => this.sendStatus(status)
      )
    ) {
      return
    }

    if (process.platform === 'darwin') {
      setMacInstallPreflightInProgress(true)
    }
    // Defer quit one tick so the renderer can flush state before windows close.
    this.pendingQuitAndInstallTimer = setTimeout(() => {
      void this.performRecordedInstall(trigger, isCurrentTeamRestart)
    }, QUIT_AND_INSTALL_DELAY_MS)
  }

  /** Setup passes its one package-type read; implicit quit install needs a replaceable copy. */
  protected configureLinuxSelfUpdate(packageType: LinuxPackageType): void {
    this.appImageUpdateTargetMissing = isAppImageWithoutUpdateTarget(packageType)
    // Interactive mode and an explicit non-root/AppImage marker are required; serve requires handoff.
    this.implicitInstallOnQuit =
      this.updateInstallMode === 'interactive' &&
      packageType === 'non-root' &&
      !this.appImageUpdateTargetMissing
  }

  /** Download and install share this gate, so neither can apply an update over this copy. */
  private refuseExternallyManagedLinuxUpdate(
    phase: 'download' | 'install',
    version: string
  ): boolean {
    const reason = getExternallyManagedLinuxInstallReason()
    if (reason === null) {
      return false
    }
    recordUpdaterLifecycle(`linux_package_externally_managed_${phase}_blocked`, { version })
    // A refused Linux pin still owns the release feed; unwind it or background checks remain disabled.
    this.clearAvailableUpdateContext()
    this.restoreReleaseUpdateSource()
    this.sendStatus({
      state: 'error',
      ...updaterCodedMessage(
        reason === 'appimage-not-replaceable'
          ? 'appImageNotReplaceable'
          : 'linuxPackageExternallyManaged'
      ),
      ...(version ? { version } : {}),
      retryable: false
    })
    return true
  }

  protected publishUpdateOffer(
    status: UpdateStatus,
    { eligible, backgroundCheck }: { eligible: boolean; backgroundCheck: boolean }
  ): void {
    if (status.state === 'available' && this.holdUpdateForTeamPolicy(status.version)) {
      return
    }
    const required = status.state === 'available' && this.isRequiredTeamUpdate(status.version)
    if (status.state === 'available' && this.autoUpdater && this.implicitInstallOnQuit) {
      this.macTeamDownloadDeferred = this.shouldDeferTeamMacStaging()
      this.autoUpdater.autoInstallOnAppQuit = !required && !this.macTeamDownloadDeferred
    }
    this.automaticDownloadOfferVersion =
      eligible && backgroundCheck && status.state === 'available' ? status.version : null
    const autoDownload =
      backgroundCheck &&
      this.pendingUserInitiatedCheckAfterInFlight === null &&
      status.state === 'available' &&
      this.canDownloadAutomatically(status.version)
    this.sendStatus(
      required
        ? { ...status, ...this.requiredUpdateStatusFields() }
        : autoDownload
          ? { ...status, automaticDownload: true }
          : status
    )
    if (required && status.state === 'available' && !status.externallyManaged) {
      this.downloadUpdate()
    } else if (autoDownload) {
      this.downloadAvailableUpdateAutomatically()
    }
  }

  protected watchMacStaging(version: string): void {
    if (this.macInstallerStagingVersion !== null) {
      return
    }
    this.macInstallerStagingVersion = version
    this.macStagingTimer = setTimeout(() => {
      this.macStagingTimer = null
      if (this.currentStatus.state === 'downloading' && this.currentStatus.version === version) {
        // Squirrel may still finish this attempt. Keep its version fenced until a native result.
        this.sendStatus({
          state: 'error',
          failurePhase: 'download',
          version,
          retryable: false,
          ...updaterCodedMessage('macStagingTimeout')
        })
      }
    }, MAC_DEFERRED_STAGING_TIMEOUT_MS)
  }

  protected finishMacStaging(): string | null {
    const version = this.macInstallerStagingVersion
    this.macInstallerStagingVersion = null
    if (this.macStagingTimer) {
      clearTimeout(this.macStagingTimer)
      this.macStagingTimer = null
    }
    return version
  }

  protected publishDownloadStatus(status: UpdateStatus): void {
    if (status.state === 'downloading' && this.isRequiredTeamUpdate(status.version)) {
      this.sendStatus({ ...status, ...this.requiredUpdateStatusFields() })
      return
    }
    if (status.state === 'downloaded') {
      this.finishMacStaging()
      if (this.holdUpdateForTeamPolicy(status.version)) {
        return
      }
      if (this.isRequiredTeamUpdate(status.version)) {
        this.publishRequiredDownload(status)
        return
      }
    }
    if (status.state !== 'downloaded' || status.version !== this.automaticDownloadVersion) {
      this.sendStatus(status)
      return
    }
    if (this.pendingQuitAndInstallTimer || this.quitAndInstallInProgress) {
      return
    }
    const automatic = this.isAutomaticDownloadAndInstallEnabled()
    this.sendStatus(automatic ? { ...status, installing: true } : status, { force: true })
    if (automatic) {
      this.quitAndInstall('automatic')
    }
  }

  protected downloadAvailableUpdateAutomatically(): void {
    if (
      !this.backgroundCheckLaunchPending &&
      this.currentStatus.state === 'available' &&
      this.canDownloadAutomatically(this.currentStatus.version)
    ) {
      this.downloadUpdate(true)
    }
  }

  private canDownloadAutomatically(version: string): boolean {
    return (
      app.isPackaged &&
      this.isAutomaticDownloadAndInstallEnabled() &&
      this.implicitInstallOnQuit &&
      this.automaticDownloadOfferVersion === version &&
      this.activeUpdateSource === 'release' &&
      !this.isPinnedBuildActive
    )
  }

  protected downloadUpdate(automatic = false): void {
    if (
      this.localBuildSelectionInProgress ||
      this.pinnedBuildSelectionInProgress ||
      this.pendingQuitAndInstallTimer ||
      this.quitAndInstallInProgress ||
      isMacInstallRequested() ||
      this.macInstallerStagingVersion !== null ||
      this.downloadInFlight
    ) {
      return
    }
    // Retain availableVersion after errors so Retry Download still works.
    const canStart =
      this.currentStatus.state === 'available' ||
      (this.currentStatus.state === 'error' && this.hasInstallableDownloadedVersion())
    if (!canStart) {
      return
    }
    const version =
      this.currentStatus.state === 'available' ? this.currentStatus.version : this.availableVersion
    if (!version || this.holdUpdateForTeamPolicy(version)) {
      return
    }
    // Enforce host installability in main for older renderers and direct IPC callers.
    if (this.refuseExternallyManagedLinuxUpdate('download', version)) {
      return
    }
    if (this.deferHeadlessServeInstall('download', version)) {
      return
    }
    this.finishMacStaging()
    this.automaticDownloadVersion = automatic ? version : null
    this.downloadInFlight = true
    const localBuildDownload = this.activeUpdateSource === 'local'
    beginMacUpdateDownload()
    // Acknowledge acceptance before setup delays progress events so the card responds immediately.
    const required = this.isRequiredTeamUpdate(version)
    this.sendStatus({
      state: 'downloading',
      percent: 0,
      version,
      ...(required ? this.requiredUpdateStatusFields() : {})
    })
    const startDownload = (): void => {
      if (this.holdUpdateForTeamPolicy(version)) {
        this.downloadInFlight = false
        return
      }
      this.getAutoUpdater()
        .downloadUpdate()
        .catch((err) => {
          this.downloadInFlight = false
          const message = String(err?.message ?? err)
          if (localBuildDownload) {
            this.sendLocalBuildErrorAndRestore(message)
          } else {
            this.sendErrorStatus(message)
            if (this.isRequiredTeamUpdate(version)) {
              this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
            }
          }
        })
    }
    // Prepare before download because Squirrel stages on completion unless staging is deferred to install.
    const preparingStaging = this.isMacStagingDeferredToInstall()
      ? null
      : prepareThisProcessShipItStaging()
    if (preparingStaging) {
      void preparingStaging.then(startDownload)
    } else {
      startDownload()
    }
  }

  protected isQuittingForUpdate(): boolean {
    return this.quittingForUpdate
  }

  /** True once the native updater is closing windows to install; false during preflight, cleanup or deferred staging. */
  isNativeUpdateInstallUnderWay(): boolean {
    return this.quitAndInstallNativeInvoked && !this.isAwaitingMacStaging()
  }
}
