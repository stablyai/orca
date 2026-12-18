import { app } from 'electron'
import * as installerSessionRelease from './updater-installer-session-release'
import { withUpdaterSpan } from '../../observability/instrumentation'
import { runWithLaunchPath } from '../../startup/shell-environment/hydrate-shell-path'
import {
  markMacQuitAndInstallInFlight,
  isMacInstallerReady,
  setMacInstallPreflightInProgress
} from '../mac-install/updater-mac-install'
import { getMacUpdateRunningInstances } from '../mac-install/macos-update-running-instances'
import { commitServeSupervisorPark } from './serve-supervisor-install-park'
import { armUpdateInstallExitWatchdog } from '../update-install-exit-watchdog'
import { getLinuxPackageType } from '../linux-package/linux-update-package-type'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { requestServeUpdateHandoff, failServeUpdateHandoff } from '../serve-update-handoff'
import { UpdaterMacInstallPreflight } from '../mac-install/updater-mac-install-preflight'
import { prepareThisProcessShipItStaging } from '../mac-install/shipit-leftover-recovery'
import { MAC_DEFERRED_STAGING_TIMEOUT_MS, type UpdateInstallTrigger } from './updater-state'
import { requiresTeamRelease } from '../releases/updater-release-policy'

export abstract class UpdaterInstallExecution extends UpdaterMacInstallPreflight {
  protected isRequiredTeamUpdate(version: string): boolean {
    return (
      requiresTeamRelease(this.getTeamUpdatePolicy?.(), app.getVersion(), version) &&
      this.allowsCurrentTeamUpdate(version)
    )
  }

  protected async performQuitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): Promise<void> {
    if (this.quitAndInstallInProgress) {
      recordUpdaterLifecycle('quit_and_install_ignored', { reason: 'already-in-progress' })
      return
    }

    if (this.pendingQuitAndInstallTimer) {
      clearTimeout(this.pendingQuitAndInstallTimer)
      this.pendingQuitAndInstallTimer = null
    }

    const pendingVersion = this.getPendingInstallVersion()
    const canProceed = (): boolean => {
      if (isCurrentTeamRestart && !isCurrentTeamRestart()) {
        this.cancelAutomaticInstall(pendingVersion)
        this.sendToMainWindow('updater:quitAndInstallAborted')
        return false
      }
      return this.canProceedWithInstall(pendingVersion, trigger)
    }
    if (this.deferHeadlessServeInstall('install', pendingVersion)) {
      return
    }
    const linuxPackageType = getLinuxPackageType()
    if (linuxPackageType === 'deb' || linuxPackageType === 'rpm') {
      recordUpdaterLifecycle('linux_package_manual_install_required', {
        packageType: linuxPackageType,
        version: pendingVersion || null
      })
      // The preload prepares renderer state before invoking; explicitly release it when main refuses.
      this.sendToMainWindow('updater:quitAndInstallAborted')
      return
    }
    if (linuxPackageType === 'unusable') {
      recordUpdaterLifecycle(
        'linux_package_marker_unusable',
        { version: pendingVersion || null },
        { level: 'warn', message: 'Linux package marker is unusable; native install blocked' }
      )
      // The preload prepares renderer state before invoking; release it when the marker is unknown.
      this.sendToMainWindow('updater:quitAndInstallAborted')
      this.sendInstallFailureStatus({
        state: 'error',
        ...updaterCodedMessage('linuxPackageMarkerUnusable'),
        ...(pendingVersion ? { version: pendingVersion } : {})
      })
      return
    }
    if (!canProceed()) {
      return
    }
    this.finishActiveUpdateCheckAttempt()
    this.clearBackgroundCheckLaunchPending()
    this.quitAndInstallInProgress = true

    // Block activate before any work so the old bundle cannot reopen during ShipIt replacement.
    this.quittingForUpdate = true
    let preparingProfile = false

    try {
      this.sendStatus(
        { state: 'downloaded', version: pendingVersion, installing: true },
        { force: true }
      )
      if (!(await this.preflightMacInstall(pendingVersion))) {
        return
      }
      markMacQuitAndInstallInFlight()
      await withUpdaterSpan({ stage: 'install' }, async (span) => {
        span.setAttribute('updater.version', pendingVersion || 'unknown')
        span.setAttribute('updater.platform', process.platform)
        const macInstallerReady = process.platform === 'darwin' ? isMacInstallerReady() : true
        span.setAttribute('updater.macosInstallerReady', macInstallerReady)
        recordUpdaterLifecycle('quit_and_install_started', {
          version: pendingVersion || null,
          trigger,
          macInstallerReady
        })
        span.addEvent('pre_quit_cleanup_start')
        preparingProfile = true
        await this.runBeforeUpdateQuitCleanup()
        preparingProfile = false
        span.addEvent('pre_quit_cleanup_done')
        if (trigger !== 'manual' && !(await this.prepareRendererForInstall(pendingVersion))) {
          return
        }
        if (!canProceed()) {
          return
        }
        await commitServeSupervisorPark(() => getMacUpdateRunningInstances())
        // Deferred staging begins inside the native install call below.
        await (this.isMacStagingDeferredToInstall() ? prepareThisProcessShipItStaging() : null)
        recordUpdaterLifecycle('quit_and_install_invoking_native', {
          version: pendingVersion || null
        })
        // Recovery may have cleared the handoff; never invoke installation afterward.
        if (!this.quitAndInstallInProgress) {
          return
        }
        if (!canProceed()) {
          return
        }
        if (
          this.updateInstallMode === 'supervised-headless-serve' &&
          // Linux supervisors watch the AppImage file instead of a handoff record.
          process.platform === 'darwin' &&
          !requestServeUpdateHandoff(pendingVersion)
        ) {
          recordUpdaterLifecycle(
            'headless_serve_handoff_failed',
            { version: pendingVersion || null },
            {
              level: 'warn',
              message: 'Could not persist supervised serve update handoff'
            }
          )
          this.sendErrorStatus(updaterCodedMessage('serveRestartPrepareFailed'), true)
          this.resetQuitForUpdateState()
          // Mark the span failed; returning alone would trace an aborted handoff as success.
          span.fail('Could not persist the supervised serve update handoff')
          return
        }

        // Mark before native invoke so synchronous errors can recover; pre-native errors cannot.
        setMacInstallPreflightInProgress(false)
        this.quitAndInstallNativeInvoked = true
        installerSessionRelease.freezeWindowListForInstaller()
        // Invoke before destroying PTYs/close guards so synchronous failure leaves the app usable.
        const supervisorOwnsRelaunch = this.updateInstallMode === 'supervised-headless-serve'
        const silent = trigger !== 'manual' || supervisorOwnsRelaunch
        runWithLaunchPath(() =>
          this.getAutoUpdater().quitAndInstall(silent, !supervisorOwnsRelaunch)
        )
        span.addEvent('native_quit_and_install_invoked')

        // Synchronous error dispatch may already have cleared the handoff; skip destructive prep.
        if (!this.quitAndInstallInProgress) {
          // Recovery set currentStatus; mark the span failed rather than return traced success.
          span.fail(
            this.currentStatus.state === 'error'
              ? this.currentStatus.message
              : 'quitAndInstall returned without invoking the installer'
          )
          return
        }

        // Deferred Squirrel staging outlives quitAndInstall; keep the server intact until staging succeeds.
        if (this.isMacStagingDeferredToInstall() && !isMacInstallerReady()) {
          // MacUpdater's retained completion listener can install late; report timeout without abandoning the live handoff.
          this.macDeferredStagingTimer = setTimeout(() => {
            this.macDeferredStagingTimer = null
            recordUpdaterLifecycle(
              'macos_deferred_staging_slow',
              { timeoutMs: MAC_DEFERRED_STAGING_TIMEOUT_MS },
              { level: 'warn', message: 'Squirrel has not staged the supervised serve update' }
            )
            this.sendInstallFailureStatus({
              state: 'error',
              message:
                'macOS has not finished preparing the update. Orca keeps serving and installs it once ready; restart the Orca service if it never does.',
              ...(pendingVersion ? { version: pendingVersion } : {}),
              retryable: false
            })
          }, MAC_DEFERRED_STAGING_TIMEOUT_MS)
          span.addEvent('awaiting_squirrel_staging')
          return
        }

        const windowCount = installerSessionRelease.releaseSessionsForInstaller()
        span.addEvent('local_pty_kill_all')
        span.addEvent('window_close_listeners_removed', { windowCount })

        // Keep activate blocked after commit; unstaged macOS installs remain recoverable on late native errors.
        if (process.platform !== 'darwin' || isMacInstallerReady()) {
          this.commitInFlightInstall()
        }
      })
    } catch (error) {
      // Past commit the installer is waiting for this process to exit; keep the handoff and watchdog intact.
      if (this.updateInstallCommitted) {
        this.recordPostCommitCleanupFailure(error)
        return
      }
      const quitAndInstallNativeInvokedBeforeReset = this.quitAndInstallNativeInvoked
      failServeUpdateHandoff('Could not invoke the native updater.')
      this.resetQuitForUpdateState()
      recordUpdaterLifecycle(
        'quit_and_install_failed',
        { errorType: error instanceof Error ? error.name : typeof error },
        {
          level: 'warn',
          message: 'Could not start update install'
        }
      )
      if (preparingProfile && pendingVersion) {
        this.sendInstallFailureStatus({
          state: 'error',
          version: pendingVersion,
          ...(this.canInstallOnNormalQuit(pendingVersion) ? { installOnQuit: true } : {}),
          retryAction: 'install',
          message: this.withInstallFailureCause('Could not prepare the session for restart.', error)
        })
        return
      }
      this.sendInstallFailureStatus({
        state: 'error',
        // A synchronous throw carries the same installer text the 'error' event would have.
        ...(quitAndInstallNativeInvokedBeforeReset
          ? this.getPreCommitInstallFailure(error)
          : updaterCodedMessage('restartToInstallFailedMac'))
      })
    }
  }

  // These downloads reach Squirrel inside quitAndInstall, after the final policy check.
  protected isMacStagingDeferredToInstall(): boolean {
    return (
      process.platform === 'darwin' &&
      (this.macTeamDownloadDeferred || this.updateInstallMode === 'supervised-headless-serve')
    )
  }

  protected isAwaitingMacStaging(): boolean {
    return (
      this.isMacStagingDeferredToInstall() &&
      this.quitAndInstallInProgress &&
      this.quitAndInstallNativeInvoked &&
      !this.updateInstallCommitted
    )
  }

  /** Squirrel staged the bundle that quitAndInstall asked for; the installer now owns the swap. */
  protected commitStagedMacInstall(): void {
    if (!this.isAwaitingMacStaging()) {
      return
    }
    // No version means turning updates off already withdrew this Restart.
    const version = this.getPendingInstallVersion()
    if (!version || this.holdUpdateForTeamPolicy(version)) {
      failServeUpdateHandoff('Team policy refused the update.')
      this.resetQuitForUpdateState()
      this.sendToMainWindow('updater:quitAndInstallAborted')
      return
    }
    this.clearMacDeferredStagingTimer()
    // Commit before fallible cleanup inside Squirrel's event so the watchdog and native quit listener still run.
    this.commitInFlightInstall()
    recordUpdaterLifecycle('macos_deferred_staging_committed', {
      version: this.getPendingInstallVersion() || null
    })
    try {
      installerSessionRelease.releaseSessionsForInstaller()
    } catch (error) {
      this.recordPostCommitCleanupFailure(error)
    }
  }

  private recordPostCommitCleanupFailure(error: unknown): void {
    recordUpdaterLifecycle(
      'post_commit_cleanup_failed',
      { errorType: error instanceof Error ? error.name : typeof error },
      {
        level: 'warn',
        message: 'Update install cleanup failed after commit; install already applied'
      }
    )
  }

  // Only Squirrel errors end staging; unrelated background-check errors must leave it active.
  protected failMacStaging(error: unknown): void {
    if (this.isAwaitingMacStaging()) {
      this.handleQuitAndInstallFailure(error)
    }
  }

  protected commitInFlightInstall(): void {
    if (!this.quitAndInstallInProgress || this.updateInstallCommitted) {
      return
    }
    this.updateInstallCommitted = true
    // After commit, wedged shutdown strands the installer waiting for this process (#4438); arm an exit watchdog.
    armUpdateInstallExitWatchdog()
  }

  // Recover only between native invoke and commit; clearing quittingForUpdate afterward could reopen the old bundle mid-install.
  protected handleQuitAndInstallFailure(error?: unknown): boolean {
    if (
      !this.quitAndInstallInProgress ||
      !this.quitAndInstallNativeInvoked ||
      this.updateInstallCommitted
    ) {
      return false
    }
    failServeUpdateHandoff('The native updater rejected the install request.')
    this.resetQuitForUpdateState()
    recordUpdaterLifecycle(
      'quit_and_install_failed_via_event',
      { errorType: error instanceof Error ? error.name : typeof error },
      {
        level: 'warn',
        message: 'Update install could not start; recovered app state'
      }
    )
    this.sendInstallFailureStatus({ state: 'error', ...this.getPreCommitInstallFailure(error) })
    return true
  }
}
