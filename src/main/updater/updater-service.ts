import type { BrowserWindow } from 'electron'
import type {
  LinuxPackageInstallInstructions,
  UpdateCheckOptions,
  UpdateStatus
} from '../../shared/updater/update-status-types'
import type {
  RemoteServerUpdateInstallResult,
  RemoteServerUpdaterSnapshot,
  RemoteServerUpdateSupport
} from '../../shared/remote-runtime/host-catalog/remote-server-update'
import type { ReleaseBuild, ReleaseChannel } from '../../shared/updater/release-channel'
import type { ReleaseBuildListOptions } from './releases/updater-release-build-cache'
import { UpdaterSetup, type UpdaterSetupOptions } from './lifecycle/updater-setup'
import type { UpdateInstallMode } from './lifecycle/updater-state'
import { UpdaterCodedError } from './lifecycle/updater-coded-error'
import { setDesktopReportUpdateStatus } from '../orca-profiles/cloud-auth/desktop-client-report'
import { registerUpdaterService } from './updater-service-slot'

// Kairo has no Studio Saelix-owned release feed yet. Keep the existing updater dormant instead of
// falling back to Orca's release infrastructure; settings and upstream environment must not re-enable it.
const APPLICATION_UPDATES_CONFIGURED = false

const updater = new UpdaterSetup()
setDesktopReportUpdateStatus(() => updater.getUpdateStatus())
// Register the guarded entry points only; callers such as settings changes must not bypass the
// application-update capability boundary above.
registerUpdaterService({
  getUpdateStatus,
  isQuittingForUpdate,
  isNativeUpdateInstallUnderWay,
  applyTeamPolicyBeforeQuit,
  applyAutomaticUpdatesSetting
})

export function resolveUpdateInstallMode(isServeMode: boolean): UpdateInstallMode {
  return updater.resolveUpdateInstallMode(isServeMode)
}

export function getUpdateStatus(): UpdateStatus {
  return updater.getUpdateStatus()
}

export function getRemoteServerUpdateSupport(): RemoteServerUpdateSupport {
  const support = updater.getRemoteServerUpdateSupport()
  return APPLICATION_UPDATES_CONFIGURED
    ? support
    : { ...support, automatic: false, reason: 'updater-unavailable' }
}

export function getRemoteServerUpdaterSnapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
  return updater.getRemoteServerUpdaterSnapshot(runtimeId)
}

export function checkForRemoteServerUpdate(
  runtimeId: string,
  options?: UpdateCheckOptions
): RemoteServerUpdaterSnapshot {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    throw new Error('remote_update_manual_required')
  }
  return updater.checkForRemoteServerUpdate(runtimeId, options)
}

export function downloadRemoteServerUpdate(runtimeId: string): RemoteServerUpdaterSnapshot {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    throw new Error('remote_update_manual_required')
  }
  return updater.downloadRemoteServerUpdate(runtimeId)
}

export function installRemoteServerUpdate(runtimeId: string): RemoteServerUpdateInstallResult {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    throw new Error('remote_update_manual_required')
  }
  return updater.installRemoteServerUpdate(runtimeId)
}

export function checkForUpdates(): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    return
  }
  updater.checkForUpdates()
}

export function checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    updater.reportApplicationUpdatesDisabled(true)
    return
  }
  updater.checkForUpdatesFromMenu(options)
}

export function applyAutomaticUpdatesSetting(enabled: boolean | undefined): void {
  if (!APPLICATION_UPDATES_CONFIGURED || enabled !== true) {
    return
  }
  updater.applyAutomaticUpdatesSetting()
}

export function downloadUpdate(): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    updater.reportApplicationUpdatesDisabled()
    return
  }
  updater.downloadUpdate()
}

export function quitAndInstall(): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    updater.reportApplicationUpdatesDisabled()
    return
  }
  updater.quitAndInstall('manual')
}

export function snoozeRequiredUpdate(): Promise<void> {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    return Promise.resolve()
  }
  return updater.snoozeRequiredUpdate()
}

export function isQuittingForUpdate(): boolean {
  return APPLICATION_UPDATES_CONFIGURED && updater.isQuittingForUpdate()
}

export function isNativeUpdateInstallUnderWay(): boolean {
  return APPLICATION_UPDATES_CONFIGURED && updater.isNativeUpdateInstallUnderWay()
}

export function applyTeamPolicyBeforeQuit(): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    return
  }
  updater.applyTeamPolicyBeforeQuit()
}

export async function getLinuxPackageInstallInstructions(): Promise<LinuxPackageInstallInstructions> {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    throw new UpdaterCodedError('applicationUpdatesDisabled')
  }
  return updater.getLinuxPackageInstallInstructions()
}

export async function showLinuxPackage(): Promise<void> {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    throw new UpdaterCodedError('applicationUpdatesDisabled')
  }
  return updater.showLinuxPackage()
}

export async function listAvailableReleaseBuilds(
  channel: ReleaseChannel,
  options?: ReleaseBuildListOptions
): Promise<ReleaseBuild[]> {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    throw new UpdaterCodedError('applicationUpdatesDisabled')
  }
  return updater.listAvailableReleaseBuilds(channel, options)
}

export function dismissNudge(): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    return
  }
  updater.dismissNudge()
}

export function dismissAvailableUpdate(): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    return
  }
  updater.dismissAvailableUpdate()
}

export function setupAutoUpdater(
  mainWindow: BrowserWindow | null,
  opts?: UpdaterSetupOptions
): void {
  if (!APPLICATION_UPDATES_CONFIGURED) {
    return
  }
  updater.setupAutoUpdater(mainWindow, opts)
}
