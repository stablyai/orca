import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import type { ReleaseBuild, ReleaseChannel } from '../../../shared/updater/release-channel'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { ReleaseBuildListOptions } from '../releases/updater-release-build-cache'
import {
  managesUpdates,
  requiredMinimumVersion,
  sameTeamUpdatePolicy
} from '../releases/updater-release-policy'
import type {
  InstallReadiness,
  LinuxPackageInstallInstructions,
  QuitAndInstallAdmission,
  UpdateCheckOptions,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import type {
  RemoteServerUpdateInstallOptions,
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { BackendInstallCheck } from '../install/install-preparation'
import type { TeamRestartOptions } from '../install/required-team-restart'
import { getLinuxPackageType } from '../linux-package/linux-update-package-type'
import { createUpdaterDiagnosticLogger } from '../linux-package/linux-package-install-diagnostic'
import { LinuxPackageRecoveryActions } from '../linux-package/updater-package-recovery'
import { configureMacShipItScheduling } from '../mac-install/macos-shipit-scheduling'
import type { UpdateNudgeStore } from '../nudges/update-nudge-campaign'
import { getServeUpdateHandoffFailure } from '../serve-update-handoff'
import { reportUpdateBlockedMarker } from '../update-blocked-marker'
import { createUpdaterCollaborators } from '../updater-collaborators'
import { registerAutoUpdaterHandlers } from '../updater-events'
import { createUpdaterHandlerContext } from '../updater-handler-context'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { handleElectronUpdaterProxyLogin } from './electron-updater-proxy-session'
import { RemoteServerUpdates } from './remote-server-updates'
import { sameTeamUpdateRestartScope } from './team-update-restart-record'
import { resolveUpdateInstallMode, type UpdaterSettingsSource } from './updater-settings'
import type {
  PreQuitCleanupFailureMode,
  UpdateInstallMode,
  UpdateInstallTrigger
} from './updater-state'
import { resolveWindowsUpdateInstallDirectory } from './windows-update-install-directory'

export type UpdaterSetupOptions = UpdateNudgeStore &
  UpdaterSettingsSource & {
    getMainWindow?: () => BrowserWindow | null
    createBackendCheck?: () => BackendInstallCheck
    onBeforeQuit?: () => void | Promise<void>
    onBeforeQuitFailure?: PreQuitCleanupFailureMode
    onTeamUpdatePolicyChanged?: (listener: () => void) => void
    teamRestart?: TeamRestartOptions
  }

/** The app updater: connects its parts to the app and electron-updater, and answers the app's calls. */
export class UpdaterSetup {
  private isInitialized = false
  private readonly updater = createUpdaterCollaborators()
  private readonly remote = new RemoteServerUpdates({
    ...this.updater,
    isUpdaterReady: () => this.isInitialized
  })
  private readonly linuxPackageRecovery = new LinuxPackageRecoveryActions({
    getStatus: () => this.updater.status.current,
    sendStatus: (status) => this.updater.status.send(status)
  })

  checkForUpdates(): void {
    this.updater.checks.checkInBackground()
  }

  checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    this.updater.checks.checkFromMenu(options)
  }

  downloadUpdate(automatic = false): void {
    this.updater.downloads.download(automatic)
  }

  private hasForcedImmediateUpdate(): boolean {
    const policy = this.updater.settings.teamPolicy()
    return Boolean(policy?.forceUpdates || requiredMinimumVersion(policy, app.getVersion()))
  }

  applyAutomaticUpdatesSetting(options?: { forceImmediate?: boolean }): void {
    const {
      settings,
      status,
      schedule,
      results,
      monitors,
      downloads,
      teamRules,
      requiredRestart,
      automaticIdleRestart
    } = this.updater
    if (!settings.areBackgroundChecksEnabled()) {
      automaticIdleRestart.cancel()
      schedule.clear()
      results.cancelBackgroundCheck()
      downloads.revealSuppressedOffer()
      return
    }
    if (this.isInitialized) {
      monitors.arm(
        options?.forceImmediate ? { forceImmediate: this.hasForcedImmediateUpdate() } : undefined
      )
    }
    if (options?.forceImmediate) {
      if (
        status.current.state === 'downloaded' &&
        !status.current.installing &&
        !status.current.teamRestart &&
        teamRules.requires(status.current.version)
      ) {
        requiredRestart.publishDownload(status.current)
        return
      }
      if (
        status.current.state === 'available' &&
        !status.current.externallyManaged &&
        teamRules.requires(status.current.version)
      ) {
        downloads.download()
        return
      }
    }
    if (!settings.isAutomaticDownloadAndInstallEnabled()) {
      automaticIdleRestart.cancel()
      downloads.revealSuppressedOffer()
      return
    }
    if (status.current.state === 'downloaded' && !status.current.installing) {
      if (settings.isAutoRestartWhenIdleEnabled()) {
        automaticIdleRestart.syncFromSettings()
      } else {
        automaticIdleRestart.cancel()
      }
    } else {
      if (!settings.isAutoRestartWhenIdleEnabled()) {
        automaticIdleRestart.cancel()
      }
      downloads.downloadOfferAutomatically({ recheckMetered: true })
    }
  }

  quitAndInstall(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    return this.updater.installs.request(trigger, isCurrentTeamRestart)
  }

  getInstallReadiness(expectedVersion?: string): InstallReadiness {
    return this.updater.installs.getInstallReadiness(expectedVersion)
  }

  snoozeRequiredUpdate(): Promise<void> {
    return this.updater.requiredRestart.snooze()
  }

  applyTeamPolicyBeforeQuit(): void {
    this.updater.quitTimeInstall.prepareForQuit()
  }

  recordInstallOnQuit(): Promise<void> {
    return this.updater.quitTimeInstall.recordInstallOnQuit()
  }

  isQuittingForUpdate(): boolean {
    return this.updater.handoff.isQuittingForUpdate
  }

  /** True once the native updater is closing windows to install; false during preflight, cleanup or deferred staging. */
  isNativeUpdateInstallUnderWay(): boolean {
    const { handoff, installer } = this.updater
    return handoff.isNativeInvoked && !installer.isAwaitingMacStaging()
  }

  getUpdateStatus(): UpdateStatus {
    return this.updater.status.current
  }

  getRemoteServerUpdateSupport(): RemoteServerUpdateSupport {
    return this.remote.support()
  }

  getRemoteServerUpdaterSnapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    return this.remote.snapshot(runtimeId)
  }

  checkForRemoteServerUpdate(
    runtimeId: string,
    options?: UpdateCheckOptions
  ): RemoteServerUpdaterSnapshot {
    return this.remote.check(runtimeId, options)
  }

  downloadRemoteServerUpdate(runtimeId: string): RemoteServerUpdaterSnapshot {
    return this.remote.download(runtimeId)
  }

  installRemoteServerUpdate(
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ): RemoteServerUpdateInstallResult {
    return this.remote.install(runtimeId, options)
  }

  resolveUpdateInstallMode(isServeMode: boolean): UpdateInstallMode {
    return resolveUpdateInstallMode(isServeMode)
  }

  async getLinuxPackageInstallInstructions(): Promise<LinuxPackageInstallInstructions> {
    return this.linuxPackageRecovery.getLinuxPackageInstallInstructions()
  }

  async showLinuxPackage(): Promise<void> {
    return this.linuxPackageRecovery.showLinuxPackage()
  }

  async listAvailableReleaseBuilds(
    channel: ReleaseChannel,
    options?: ReleaseBuildListOptions
  ): Promise<ReleaseBuild[]> {
    return this.updater.chosenBuilds.list(channel, options)
  }

  dismissNudge(): void {
    this.updater.nudges.dismiss()
  }

  dismissAvailableUpdate(): void {
    this.updater.chosenBuilds.dismiss()
    this.updater.status.dismissError()
  }

  setupAutoUpdater(mainWindow: BrowserWindow | null, opts?: UpdaterSetupOptions): void {
    const {
      settings,
      feed,
      nudges,
      status,
      monitors,
      quitTimeInstall,
      requiredRestart,
      preparation
    } = this.updater
    // Keep direct-window callers compatible; desktop composition supplies the lifecycle getter.
    status.connectWindow(
      opts?.getMainWindow ?? (mainWindow ? () => mainWindow : status.getMainWindow)
    )
    settings.connect(opts ?? {})
    nudges.connectStore(opts ?? {})
    requiredRestart.connect(opts?.teamRestart)
    preparation.connect(opts ?? {})

    const serveHandoffFailure = getServeUpdateHandoffFailure()
    if (serveHandoffFailure) {
      recordUpdaterLifecycle(
        'headless_serve_handoff_failed',
        { reason: serveHandoffFailure.reason },
        { level: 'warn', message: 'Supervised serve update did not complete' }
      )
      status.send({
        state: 'error',
        ...updaterCodedMessage('serveUpdateIncomplete', { reason: serveHandoffFailure.reason }),
        failurePhase: 'install',
        version: serveHandoffFailure.targetVersion,
        userInitiated: true
      })
    }

    if (!app.isPackaged) {
      return
    }

    const autoUpdater = feed.autoUpdater()
    configureMacShipItScheduling()
    // Start automatic downloads after Orca publishes the offer and finishes release checks.
    autoUpdater.autoDownload = false
    if (feed.source === 'release') {
      autoUpdater.allowDowngrade = false
      autoUpdater.disableDifferentialDownload = false
    }
    // Implicit quit install requires interactive mode and an explicit non-root/AppImage marker; serve requires handoff.
    quitTimeInstall.setSupported(
      settings.installMode === 'interactive' && getLinuxPackageType() === 'non-root'
    )
    autoUpdater.autoInstallOnAppQuit = false
    quitTimeInstall.applyTeamPolicy()
    // MacUpdater ignores quitAndInstall arguments; only the surviving CLI supervisor may relaunch serve.
    autoUpdater.autoRunAppAfterInstall = settings.installMode === 'interactive'
    // Keep native updater diagnostics visible through local logging.
    autoUpdater.logger = createUpdaterDiagnosticLogger() as never
    const installDirectory = resolveWindowsUpdateInstallDirectory(
      process.platform,
      process.execPath
    )
    if (installDirectory) {
      // NsisUpdater reads installDirectory, which the cross-platform AppUpdater type omits.
      Object.assign(autoUpdater, { installDirectory })
    }

    // Security: never re-add a verifyUpdateCodeSignature override — a no-op disables electron-updater's built-in Authenticode check and accepts any installer.
    if (feed.source === 'release') {
      feed.pointAt('https://github.com/stablyai/orca/releases/latest/download')
    }
    if (this.isInitialized) {
      return
    }
    this.isInitialized = true
    if (process.platform === 'win32') {
      void reportUpdateBlockedMarker()
    }
    autoUpdater.on('login', handleElectronUpdaterProxyLogin)

    let previousPolicy = settings.teamPolicy()
    let previousScope = requiredRestart.scope()
    opts?.onTeamUpdatePolicyChanged?.(() => {
      const next = settings.teamPolicy()
      const nextScope = requiredRestart.scope()
      const checkNeeded =
        (managesUpdates(previousPolicy) || managesUpdates(next)) &&
        (!sameTeamUpdatePolicy(previousPolicy, next) ||
          !sameTeamUpdateRestartScope(previousScope, nextScope))
      previousPolicy = next
      previousScope = nextScope
      if (!checkNeeded || requiredRestart.invalidate()) {
        return
      }
      monitors.applyTeamPolicyChange(next)
    })

    registerAutoUpdaterHandlers(createUpdaterHandlerContext(autoUpdater, this.updater))

    monitors.start({
      lastUpdateCheckAt: opts?.getLastUpdateCheckAt?.() ?? null,
      forceImmediate: this.hasForcedImmediateUpdate()
    })
  }
}
