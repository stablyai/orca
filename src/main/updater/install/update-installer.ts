import { app } from 'electron'
import { withUpdaterSpan } from '../../observability/instrumentation'
import { runWithLaunchPath } from '../../shell-environment/hydrate-shell-path'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import type { UpdateCheckRun } from '../checks/update-check-run'
import {
  getPreCommitInstallFailure,
  withInstallFailureCause
} from '../lifecycle/install-failure-message'
import {
  commitServeSupervisorPark,
  refreshDesktopRestartCommit,
  ServeSupervisorParkCommitRefusedError
} from '../lifecycle/serve-supervisor-install-park'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import * as installerSessionRelease from '../lifecycle/updater-installer-session-release'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  isLocalWindowInstall,
  MAC_DEFERRED_STAGING_TIMEOUT_MS,
  recordUpdaterOutcome,
  type UpdateInstallTrigger
} from '../lifecycle/updater-state'
import { getLinuxPackageType } from '../linux-package/linux-update-package-type'
import { getMacUpdateRunningInstances } from '../mac-install/macos-update-running-instances'
import {
  isMacInstallerReady,
  markMacQuitAndInstallInFlight,
  prepareRestart,
  setMacInstallPreflightInProgress
} from '../mac-install/updater-mac-install'
import type { UpdateFeed } from '../releases/update-feed'
import { failServeUpdateHandoff, requestServeUpdateHandoff } from '../serve-update-handoff'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { InstallHandoff } from './install-handoff'
import type { InstallBlockers, InstallPreparation } from './install-preparation'
import { preflightMacInstall } from './mac-install-preflight'
import type { QuitTimeInstall } from './quit-time-install'
import type { RequiredTeamRestart } from './required-team-restart'

function installOutcomeTrigger(trigger: UpdateInstallTrigger): AppUpdateOutcome['trigger'] {
  return trigger === 'team-policy' ? 'team' : trigger === 'automatic' ? 'background' : 'manual'
}

/** Runs one admitted restart into the native installer, and rolls it back if that fails. */
export class UpdateInstaller {
  private activeTrigger: AppUpdateOutcome['trigger'] = 'manual'
  private activeRun: {
    trigger: UpdateInstallTrigger
    isCurrent?: () => boolean
    needsTeamAttemptRecord?: boolean
  } | null = null

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      handoff: InstallHandoff
      preparation: InstallPreparation
      quitTimeInstall: QuitTimeInstall
      requiredRestart: RequiredTeamRestart
    }
  ) {}

  /** Promotes an in-flight automatic idle attempt so a user/team request arriving mid-preflight is not lost. */
  promoteInFlightAutomatic(
    trigger: Exclude<UpdateInstallTrigger, 'automatic'>,
    isCurrent?: () => boolean
  ): boolean {
    if (
      !this.activeRun ||
      this.activeRun.trigger !== 'automatic' ||
      this.updater.handoff.isNativeInvoked
    ) {
      return false
    }
    this.activeRun.trigger = trigger
    this.activeRun.isCurrent = isCurrent
    if (trigger === 'team-policy') {
      this.activeRun.needsTeamAttemptRecord = true
    }
    this.activeTrigger = installOutcomeTrigger(trigger)
    return true
  }

  async run(trigger: UpdateInstallTrigger, isCurrentTeamRestart?: () => boolean): Promise<void> {
    const {
      settings,
      feed,
      check,
      status,
      handoff,
      preparation,
      quitTimeInstall,
      requiredRestart
    } = this.updater
    if (handoff.isInProgress) {
      recordUpdaterLifecycle('quit_and_install_ignored', { reason: 'already-in-progress' })
      return
    }

    handoff.clearRequestTimer()

    const pendingVersion = status.pendingInstallVersion()
    const runState: {
      trigger: UpdateInstallTrigger
      isCurrent?: () => boolean
      needsTeamAttemptRecord?: boolean
    } = { trigger, isCurrent: isCurrentTeamRestart }
    this.activeTrigger = installOutcomeTrigger(runState.trigger)
    const canProceed = (blockers?: InstallBlockers): boolean => {
      if (runState.isCurrent && !runState.isCurrent()) {
        preparation.cancelAutomaticInstall(pendingVersion)
        status.notifyWindow('updater:quitAndInstallAborted')
        if (runState.trigger === 'automatic') {
          preparation.resumeAutomaticInstallIfEnabled(pendingVersion)
        }
        return false
      }
      return preparation.canProceed(pendingVersion, runState.trigger, blockers)
    }
    if (preparation.deferUnsupervisedServe('install', pendingVersion)) {
      this.recordOutcome('deferred', 'serve_unsupervised')
      return
    }
    const linuxPackageType = getLinuxPackageType()
    if (linuxPackageType === 'deb' || linuxPackageType === 'rpm') {
      recordUpdaterLifecycle('linux_package_manual_install_required', {
        packageType: linuxPackageType,
        version: pendingVersion || null
      })
      this.recordOutcome('deferred', 'externally_managed')
      // The preload prepares renderer state before invoking; explicitly release it when main refuses.
      status.notifyWindow('updater:quitAndInstallAborted')
      return
    }
    if (linuxPackageType === 'unusable') {
      recordUpdaterLifecycle(
        'linux_package_marker_unusable',
        { version: pendingVersion || null },
        { level: 'warn', message: 'Linux package marker is unusable; native install blocked' }
      )
      this.recordOutcome('deferred', 'externally_managed')
      // The preload prepares renderer state before invoking; release it when the marker is unknown.
      status.notifyWindow('updater:quitAndInstallAborted')
      requiredRestart.sendInstallFailure({
        state: 'error',
        ...updaterCodedMessage('linuxPackageMarkerUnusable'),
        ...(pendingVersion ? { version: pendingVersion } : {})
      })
      return
    }
    if (!canProceed()) {
      return
    }
    check.stop()
    handoff.begin()
    this.activeRun = runState
    let preparingProfile = false

    try {
      const backend = preparation.createBackendCheck?.()
      if (backend) {
        preparingProfile = true
        backend.assertConnected()
        const blockers = await backend.read()
        backend.assertConnected()
        if (!handoff.isInProgress || !canProceed(blockers)) {
          return
        }
        preparingProfile = false
      }
      if (runState.needsTeamAttemptRecord) {
        runState.needsTeamAttemptRecord = false
        const recordSaved = await requiredRestart.recordAttempt(pendingVersion, true)
        if (!recordSaved || !handoff.isInProgress || !canProceed()) {
          if (!recordSaved) {
            handoff.reset()
            status.notifyWindow('updater:quitAndInstallAborted')
          }
          return
        }
      }
      status.send(
        { state: 'downloaded', version: pendingVersion, installing: true },
        { force: true }
      )
      if (!(await preflightMacInstall(this.updater, pendingVersion, () => runState.trigger))) {
        this.recordOutcome('deferred', 'running_instances')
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
          trigger: runState.trigger,
          macInstallerReady
        })
        span.addEvent('pre_quit_cleanup_start')
        preparingProfile = true
        backend?.assertConnected()
        await preparation.runBeforeQuitCleanup()
        backend?.assertConnected()
        preparingProfile = false
        span.addEvent('pre_quit_cleanup_done')
        if (
          !isLocalWindowInstall(runState.trigger) &&
          !(await preparation.prepareRenderer(pendingVersion))
        ) {
          this.recordOutcome('failed', 'prepare_failed')
          return
        }
        if (runState.trigger === 'after-staging') {
          await preparation.renewRenderer()
        }
        if (!canProceed()) {
          return
        }
        const desktopRestart =
          process.platform === 'darwin' && app.isPackaged && settings.installMode === 'interactive'
            ? (() => {
                const sourceVersion = app.getVersion().trim()
                const targetVersion = pendingVersion.trim()
                return sourceVersion.length > 0 &&
                  targetVersion.length > 0 &&
                  sourceVersion !== targetVersion
                  ? {
                      sourceVersion,
                      targetVersion,
                      ...(app.commandLine.getSwitchValue('user-data-dir')
                        ? { userDataDir: app.getPath('userData') }
                        : {})
                    }
                  : undefined
              })()
            : undefined
        try {
          await commitServeSupervisorPark(
            () => getMacUpdateRunningInstances(),
            Date.now,
            desktopRestart
          )
        } catch (error) {
          if (
            error instanceof ServeSupervisorParkCommitRefusedError &&
            runState.trigger === 'automatic'
          ) {
            handoff.reset()
            status.notifyWindow('updater:quitAndInstallAborted')
            preparation.holdAutomaticInstall(pendingVersion)
            recordUpdaterLifecycle(
              error.reason === 'probe_failed'
                ? 'macos_running_instances_check_failed'
                : 'macos_install_blocked_by_running_instances',
              error.reason === 'probe_failed'
                ? undefined
                : {
                    pids: error.pids.slice(0, 10).join(', '),
                    count: error.pids.length,
                    reason: error.reason
                  }
            )
            this.recordOutcome('deferred', 'running_instances')
            return
          }
          throw error
        }
        // Deferred staging begins inside the native install call below.
        await (quitTimeInstall.isMacStagingDeferred() ? prepareRestart() : null)
        let blockers: InstallBlockers | undefined
        if (backend && handoff.isInProgress) {
          preparingProfile = true
          backend.assertConnected()
          blockers = await backend.read()
          backend.assertConnected()
          preparingProfile = false
        }
        recordUpdaterLifecycle('quit_and_install_invoking_native', {
          version: pendingVersion || null
        })
        // Recovery may have cleared the handoff; never invoke installation afterward.
        if (!handoff.isInProgress || !canProceed(blockers)) {
          return
        }
        if (
          settings.installMode === 'supervised-headless-serve' &&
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
          this.recordOutcome('failed', 'serve_handoff_failed')
          status.sendError(updaterCodedMessage('serveRestartPrepareFailed'), true)
          handoff.reset()
          // Mark the span failed; returning alone would trace an aborted handoff as success.
          span.fail('Could not persist the supervised serve update handoff')
          return
        }

        // Mark before native invoke so synchronous errors can recover; pre-native errors cannot.
        setMacInstallPreflightInProgress(false)
        handoff.markNativeInvoked()
        installerSessionRelease.freezeWindowListForInstaller()
        // Invoke before destroying PTYs/close guards so synchronous failure leaves the app usable.
        const supervisorOwnsRelaunch = settings.installMode === 'supervised-headless-serve'
        const silent = !isLocalWindowInstall(runState.trigger) || supervisorOwnsRelaunch
        runWithLaunchPath(() => feed.autoUpdater().quitAndInstall(silent, !supervisorOwnsRelaunch))
        span.addEvent('native_quit_and_install_invoked')

        // Synchronous error dispatch may already have cleared the handoff; skip destructive prep.
        if (!handoff.isInProgress) {
          // Recovery set the status; mark the span failed rather than return traced success.
          span.fail(
            status.current.state === 'error'
              ? status.current.message
              : 'quitAndInstall returned without invoking the installer'
          )
          return
        }

        // Deferred Squirrel staging outlives quitAndInstall; keep the server intact until staging succeeds.
        if (quitTimeInstall.isMacStagingDeferred() && !isMacInstallerReady()) {
          // MacUpdater's retained completion listener can install late; report timeout without abandoning the live handoff.
          handoff.awaitMacStaging(() => {
            recordUpdaterLifecycle(
              'macos_deferred_staging_slow',
              { timeoutMs: MAC_DEFERRED_STAGING_TIMEOUT_MS },
              { level: 'warn', message: 'Squirrel has not staged the supervised serve update' }
            )
            this.recordOutcome('deferred', 'mac_staging_slow')
            requiredRestart.sendInstallFailure({
              state: 'error',
              message:
                'macOS has not finished preparing the update. Orca keeps serving and installs it once ready; restart the Orca service if it never does.',
              ...(pendingVersion ? { version: pendingVersion } : {}),
              retryable: false
            })
          })
          span.addEvent('awaiting_squirrel_staging')
          return
        }

        const windowCount = installerSessionRelease.releaseSessionsForInstaller()
        span.addEvent('local_pty_kill_all')
        span.addEvent('window_close_listeners_removed', { windowCount })

        // Keep activate blocked after commit; unstaged macOS installs remain recoverable on late native errors.
        if (process.platform !== 'darwin' || isMacInstallerReady()) {
          handoff.commit()
          this.recordOutcome('handoff', 'none')
        }
      })
    } catch (error) {
      // Past commit the installer is waiting for this process to exit; keep the handoff and watchdog intact.
      if (handoff.isCommitted) {
        this.recordPostCommitCleanupFailure(error)
        return
      }
      const quitAndInstallNativeInvokedBeforeReset = handoff.isNativeInvoked
      failServeUpdateHandoff('Could not invoke the native updater.')
      handoff.reset()
      recordUpdaterLifecycle(
        'quit_and_install_failed',
        { errorType: error instanceof Error ? error.name : typeof error },
        {
          level: 'warn',
          message: 'Could not start update install'
        }
      )
      this.recordOutcome('failed', preparingProfile ? 'prepare_failed' : 'native_install_failed')
      if (preparingProfile && pendingVersion) {
        requiredRestart.sendInstallFailure({
          state: 'error',
          version: pendingVersion,
          ...(status.installsOnNormalQuit(pendingVersion) ? { installOnQuit: true } : {}),
          retryAction: 'install',
          message: withInstallFailureCause('Could not prepare the session for restart.', error)
        })
        return
      }
      requiredRestart.sendInstallFailure({
        state: 'error',
        // A synchronous throw carries the same installer text the 'error' event would have.
        ...(quitAndInstallNativeInvokedBeforeReset
          ? getPreCommitInstallFailure(error)
          : updaterCodedMessage('restartToInstallFailedMac'))
      })
    } finally {
      if (this.activeRun === runState) {
        this.activeRun = null
      }
    }
  }

  isAwaitingMacStaging(): boolean {
    const { handoff, quitTimeInstall } = this.updater
    return quitTimeInstall.isMacStagingDeferred() && handoff.isRecoverable
  }

  /** Squirrel staged the bundle that quitAndInstall asked for; the installer now owns the swap. */
  commitStagedMacInstall(): void {
    const { status, handoff } = this.updater
    if (!this.isAwaitingMacStaging()) {
      return
    }
    handoff.clearMacStagingTimer()
    // Commit before fallible cleanup inside Squirrel's event so the watchdog and native quit listener still run.
    handoff.commit()
    void refreshDesktopRestartCommit()
    this.recordOutcome('handoff', 'none')
    recordUpdaterLifecycle('macos_deferred_staging_committed', {
      version: status.pendingInstallVersion() || null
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
  failMacStaging(error: unknown): void {
    if (this.isAwaitingMacStaging()) {
      this.recoverFromFailure(error)
    }
  }

  // Recover only between native invoke and commit; clearing quittingForUpdate afterward could reopen the old bundle mid-install.
  recoverFromFailure(error?: unknown): boolean {
    const { handoff, requiredRestart } = this.updater
    if (!handoff.isRecoverable) {
      return false
    }
    failServeUpdateHandoff('The native updater rejected the install request.')
    handoff.reset()
    recordUpdaterLifecycle(
      'quit_and_install_failed_via_event',
      { errorType: error instanceof Error ? error.name : typeof error },
      {
        level: 'warn',
        message: 'Update install could not start; recovered app state'
      }
    )
    this.recordOutcome('failed', 'native_install_failed')
    requiredRestart.sendInstallFailure({ state: 'error', ...getPreCommitInstallFailure(error) })
    return true
  }

  private recordOutcome(
    result: AppUpdateOutcome['result'],
    reason: AppUpdateOutcome['reason']
  ): void {
    recordUpdaterOutcome({ stage: 'install', trigger: this.activeTrigger, result, reason })
  }
}
