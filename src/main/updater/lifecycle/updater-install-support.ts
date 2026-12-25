import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { hasAutomaticInstallBlockingWork } from './automatic-install-blocking-work'
import { prepareRendererForUpdate } from '../../window/renderer-relays/native-unload-coordinator'
import { wslMoveInstallHold } from './updater-wsl-move-install-hold'
import { app } from 'electron'
import type { CancellationToken } from 'electron-updater'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { disarmUpdateInstallExitWatchdog } from '../update-install-exit-watchdog'
import { resetMacInstallState } from '../mac-install/updater-mac-install'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { compareVersions } from '../releases/updater-fallback'
import {
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  PRE_QUIT_CLEANUP_TIMEOUT_MS,
  REQUIRED_PRE_QUIT_CLEANUP_TIMEOUT_MS,
  type UpdateInstallTrigger
} from './updater-state'
import { UpdaterCheckState } from './updater-check-state'
import { releaseServeSupervisorPark } from './serve-supervisor-install-park'
import { resumeWindowListAfterInstallerAbort } from './updater-installer-session-release'
import {
  managesUpdates,
  teamAllowsUpdate,
  type TeamUpdatePolicy
} from '../releases/updater-release-policy'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

export abstract class UpdaterInstallSupport extends UpdaterCheckState {
  protected downloadToken: CancellationToken | null = null
  protected rejectedInstaller = false

  protected configureTeamReleaseChannel(
    team: TeamUpdatePolicy | undefined,
    includePrerelease: boolean
  ): void {
    const managed = Boolean(team?.updateChannel || team?.minimumVersion || team?.forceUpdates)
    if (managed || this.teamControlledPrerelease) {
      this.getAutoUpdater().allowPrerelease = includePrerelease
      this.teamControlledPrerelease = managed
    }
  }

  protected pinTeamApprovedReleaseFeed(
    url: string,
    policy: TeamUpdatePolicy | undefined,
    tags: readonly string[]
  ): void {
    this.teamUpdateApproval = { policy, tags }
    this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(url))
  }

  protected allowsCurrentTeamUpdate(version: string): boolean {
    const routine = this.activeUpdateSource === 'release' && !this.isPinnedBuildActive
    const policy = this.getTeamUpdatePolicy?.()
    return teamAllowsUpdate(policy, this.teamUpdateApproval, app.getVersion(), version, routine)
  }

  protected holdUpdateForTeamPolicy(version: string, scheduleRetry = true): boolean {
    if (this.allowsCurrentTeamUpdate(version)) {
      return false
    }
    if (this.autoUpdater) {
      this.autoUpdater.autoInstallOnAppQuit = false
    }
    this.checkAttempts.finish()
    this.clearBackgroundCheckLaunchPending()
    this.clearAvailableUpdateContext()
    this.restoreReleaseUpdateSource()
    this.sendStatus({ state: 'error', ...updaterCodedMessage('teamUpdatePolicy') })
    if (scheduleRetry) {
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
    return true
  }

  protected shouldDeferTeamMacStaging(): boolean {
    return process.platform === 'darwin' && managesUpdates(this.getTeamUpdatePolicy?.())
  }

  cancelDownload(downloadId: number): boolean {
    const status = this.currentStatus
    if (
      status.state !== 'downloading' ||
      status.downloadId !== downloadId ||
      !this.downloadToken ||
      this.downloadToken.cancelled ||
      this.isRequiredTeamUpdate(status.version)
    ) {
      return false
    }
    this.automaticDownloadVersion = null
    this.automaticDownloadOfferVersion = null
    this.downloadToken.cancel()
    return true
  }

  protected shouldAcceptDownloadedUpdate(version: string, obsolete: boolean): boolean {
    // Cache validation can finish after cancellation. MacUpdater reads this flag before staging.
    const accepted =
      !this.downloadToken?.cancelled && !obsolete && !this.holdUpdateForTeamPolicy(version)
    this.rejectedInstaller = !accepted
    this.macTeamDownloadDeferred ||= this.shouldDeferTeamMacStaging()
    if (this.autoUpdater) {
      this.autoUpdater.autoInstallOnAppQuit =
        accepted &&
        this.implicitInstallOnQuit &&
        !this.macTeamDownloadDeferred &&
        !this.isRequiredTeamUpdate(version)
    }
    return accepted
  }

  protected getKnownReleaseUrl(): string | undefined {
    return this.availableReleaseUrl ?? undefined
  }

  protected hasInstallableDownloadedVersion(): boolean {
    return (
      this.availableVersion !== null &&
      // Local and pinned builds may intentionally downgrade.
      (this.activeUpdateSource !== 'release' ||
        this.isPinnedBuildActive ||
        compareVersions(this.availableVersion, app.getVersion()) > 0)
    )
  }

  protected getPendingInstallVersion(): string {
    if (this.availableVersion) {
      return this.availableVersion
    }
    if (this.currentStatus.state === 'downloading' || this.currentStatus.state === 'downloaded') {
      return this.currentStatus.version
    }
    if (
      this.currentStatus.state === 'error' &&
      this.currentStatus.recovery?.kind === 'linux-package-install'
    ) {
      return this.currentStatus.recovery.version
    }
    return ''
  }

  protected deferHeadlessServeInstall(phase: 'download' | 'install', version: string): boolean {
    if (this.updateInstallMode !== 'unsupported-headless-serve') {
      return false
    }
    const diagnosticVersion = version || 'unknown'
    if (this.lastInstallDeferralVersion[phase] !== diagnosticVersion) {
      this.lastInstallDeferralVersion[phase] = diagnosticVersion
      recordUpdaterLifecycle(
        'headless_serve_install_deferred',
        { phase, version: version || null },
        {
          level: 'warn',
          message: 'Update install deferred while hosting orca serve'
        }
      )
    }
    this.sendErrorStatus(updaterCodedMessage('serveNotSupervised'), true)
    return true
  }

  protected canProceedWithInstall(version: string, trigger: UpdateInstallTrigger): boolean {
    if (
      this.holdUpdateForTeamPolicy(version) ||
      (trigger === 'team-policy' && !this.isRequiredTeamUpdate(version))
    ) {
      this.resetQuitForUpdateState()
      this.sendToMainWindow('updater:quitAndInstallAborted')
      return false
    }
    const automatic = trigger === 'automatic'
    if (automatic && !this.isAutomaticDownloadAndInstallEnabled()) {
      this.cancelAutomaticInstall(version)
      return false
    }

    const wslHold = wslMoveInstallHold()
    if (!wslHold && !(automatic && hasAutomaticInstallBlockingWork())) {
      return true
    }

    this.resetQuitForUpdateState()
    this.sendToMainWindow('updater:quitAndInstallAborted')
    if (!wslHold) {
      // Live sessions deliberately hold the restart; the update stays ready and a later check retries.
      this.sendStatus({ state: 'downloaded', version, automaticInstallHeld: true }, { force: true })
      return false
    }
    recordUpdaterLifecycle(wslHold.lifecycleEvent, { version: version || null })
    this.sendInstallFailureStatus({
      state: 'error',
      version,
      retryAction: 'install',
      message: wslHold.message
    })
    return false
  }

  protected abstract isRequiredTeamUpdate(version: string): boolean

  protected async prepareRendererForInstall(version: string): Promise<boolean> {
    const window = this.getMainWindow()
    if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      this.cancelRendererInstallPreparation = await prepareRendererForUpdate(window.webContents)
      if (!this.cancelRendererInstallPreparation) {
        this.resetQuitForUpdateState()
        this.sendInstallFailureStatus({
          state: 'error',
          version,
          retryAction: 'install',
          ...(this.canInstallOnNormalQuit(version) ? { installOnQuit: true } : {}),
          ...updaterCodedMessage('automaticInstallCheckpointFailed')
        })
        return false
      }
    }
    return true
  }

  protected cancelAutomaticInstall(version: string): void {
    this.resetQuitForUpdateState()
    this.sendStatus({ state: 'downloaded', version }, { force: true })
  }

  protected resetQuitForUpdateState(): void {
    this.cancelRendererInstallPreparation?.()
    this.cancelRendererInstallPreparation = null
    this.quitAndInstallInProgress = false
    this.quittingForUpdate = false
    this.updateInstallCommitted = false
    this.quitAndInstallNativeInvoked = false
    this.clearMacDeferredStagingTimer()
    disarmUpdateInstallExitWatchdog()
    resetMacInstallState()
    resumeWindowListAfterInstallerAbort()
    void releaseServeSupervisorPark()
  }

  protected clearMacDeferredStagingTimer(): void {
    if (this.macDeferredStagingTimer) {
      clearTimeout(this.macDeferredStagingTimer)
      this.macDeferredStagingTimer = null
    }
  }

  /** Force repeated failures through the preload abort relay or identical retries leave the renderer stuck at its restart checkpoint. */
  protected sendInstallFailureStatus(status: UpdateStatus): void {
    this.sendStatus(status.state === 'error' ? { ...status, failurePhase: 'install' } : status, {
      force: true
    })
  }

  protected isQuitAndInstallHandoffActive(): boolean {
    return this.quitAndInstallInProgress
  }

  protected async runBeforeUpdateQuitCleanup(): Promise<void> {
    if (!this.onBeforeQuitCleanup) {
      return
    }

    const timeoutMs =
      this.onBeforeQuitFailure === 'abort'
        ? REQUIRED_PRE_QUIT_CLEANUP_TIMEOUT_MS
        : PRE_QUIT_CLEANUP_TIMEOUT_MS
    let timeout: ReturnType<typeof setTimeout> | null = null
    const cleanup = Promise.resolve()
      .then(() => this.onBeforeQuitCleanup?.())
      .catch((error) => {
        recordUpdaterLifecycle(
          'pre_quit_cleanup_failed',
          { errorType: error instanceof Error ? error.name : typeof error },
          {
            level: 'warn',
            message:
              this.onBeforeQuitFailure === 'abort'
                ? 'Pre-quit cleanup failed; aborting update install'
                : 'Pre-quit cleanup failed; continuing update install'
          }
        )
        if (this.onBeforeQuitFailure === 'abort') {
          throw error
        }
      })
    const timeoutResult = new Promise<'timeout'>((resolve) => {
      timeout = setTimeout(() => resolve('timeout'), timeoutMs)
    })

    try {
      const result = await Promise.race([cleanup.then(() => 'done' as const), timeoutResult])
      if (result === 'timeout') {
        recordUpdaterLifecycle(
          'pre_quit_cleanup_timeout',
          { timeoutMs },
          {
            level: 'warn',
            message:
              this.onBeforeQuitFailure === 'abort'
                ? `Pre-quit cleanup exceeded ${timeoutMs}ms; aborting update install`
                : `Pre-quit cleanup exceeded ${timeoutMs}ms; continuing update install`
          }
        )
        if (this.onBeforeQuitFailure === 'abort') {
          throw new Error(`Pre-quit cleanup exceeded ${timeoutMs}ms before update install`)
        }
      }
    } finally {
      if (timeout) {
        clearTimeout(timeout)
      }
    }
  }
}
