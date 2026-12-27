import { app } from 'electron'
import { translateMain } from '../../i18n/main-i18n'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import { UPDATER_IN_BUILD } from '#shared/updater/updater-build-switch'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import {
  assertExpectedRemoteUpdateVersion,
  type RemoteServerUpdateInstallOptions,
  type RemoteServerUpdateInstallResult,
  type RemoteServerUpdaterSnapshot,
  type RemoteServerUpdateSupport
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { UpdateChecks } from '../checks/update-checks'
import type { InstallHandoff } from '../install/install-handoff'
import type { InstallRequests } from '../install/install-requests'
import type { MacStagingWatch } from '../install/mac-staging-watch'
import { hasAppImagePathEnvironment } from '../../cli/appimage/appimage-runtime-identity'
import type { UpdateFeed } from '../releases/update-feed'
import { chatMoveInstallHeld } from './chat-move-install-hold'
import type { TeamUpdateRules } from './team-update-rules'
import type { UpdateDownloads } from './update-downloads'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'

/** Lets a paired client check, download and install this server's update. */
export class RemoteServerUpdates {
  constructor(
    private readonly updater: {
      settings: Pick<UpdaterSettings, 'installMode'>
      feed: Pick<UpdateFeed, 'isSelectingBuild'>
      status: Pick<UpdateStatusPublisher, 'current' | 'pendingInstallVersion'>
      teamRules: Pick<TeamUpdateRules, 'hold'>
      macStaging: Pick<MacStagingWatch, 'version'>
      handoff: Pick<InstallHandoff, 'isRequested'>
      checks: Pick<UpdateChecks, 'checkFromMenu'>
      downloads: Pick<UpdateDownloads, 'download'>
      installs: Pick<InstallRequests, 'request' | 'selfInstallablePackageType'>
      isUpdaterReady: () => boolean
    }
  ) {}

  support(): RemoteServerUpdateSupport {
    const { settings, installs, isUpdaterReady } = this.updater
    const distribution = { kind: 'app' as const, arch: process.arch }
    if (!UPDATER_IN_BUILD) {
      // Clients already released have words for this reason: updates are turned off on this server.
      return {
        installMode: settings.installMode,
        automatic: false,
        reason: 'disabled-by-host-policy',
        distribution
      }
    }
    if (!app.isPackaged) {
      return {
        installMode: settings.installMode,
        automatic: false,
        reason: 'unpackaged-build',
        distribution
      }
    }
    if (!isUpdaterReady()) {
      return {
        installMode: settings.installMode,
        automatic: false,
        reason: 'updater-unavailable',
        distribution
      }
    }
    const linuxPackageType = installs.selfInstallablePackageType()
    if (
      linuxPackageType === null ||
      // Without $APPIMAGE (e.g. a distro package of the extracted tree) the native updater is
      // inactive: its checks resolve with no result, which clients would read as "up to date".
      (process.platform === 'linux' &&
        linuxPackageType === 'non-root' &&
        !hasAppImagePathEnvironment())
    ) {
      return {
        installMode: settings.installMode,
        automatic: false,
        reason: 'manual-service-update-required',
        distribution
      }
    }
    return {
      installMode: settings.installMode,
      automatic: true,
      reason: 'available',
      distribution
    }
  }

  snapshot(runtimeId: string): RemoteServerUpdaterSnapshot {
    return {
      appVersion: app.getVersion(),
      runtimeId,
      support: this.support(),
      status: this.updater.status.current,
      pinnedVersionSupported: true
    }
  }

  private assertAvailable(): void {
    if (!this.support().automatic) {
      throw new Error('remote_update_manual_required')
    }
  }

  check(runtimeId: string, options?: UpdateCheckOptions): RemoteServerUpdaterSnapshot {
    this.assertAvailable()
    this.assertIdle()
    this.updater.checks.checkFromMenu(options)
    const snapshot = this.snapshot(runtimeId)
    const targetTag = options?.targetTag?.trim()
    return targetTag ? { ...snapshot, pinnedVersion: normalizeTagToVersion(targetTag) } : snapshot
  }

  download(runtimeId: string): RemoteServerUpdaterSnapshot {
    const { status, downloads } = this.updater
    this.assertAvailable()
    this.assertIdle()
    if (status.current.state !== 'available') {
      throw new Error('remote_update_not_available')
    }
    downloads.download()
    return this.snapshot(runtimeId)
  }

  install(
    runtimeId: string,
    options?: RemoteServerUpdateInstallOptions
  ): RemoteServerUpdateInstallResult {
    const { status, teamRules, installs } = this.updater
    this.assertAvailable()
    this.assertIdle()
    if (status.current.state !== 'downloaded') {
      throw new Error('remote_update_not_downloaded')
    }
    if (chatMoveInstallHeld()) {
      throw new Error('remote_update_busy')
    }
    const targetVersion = status.current.version
    const pendingVersion = status.pendingInstallVersion()
    assertExpectedRemoteUpdateVersion(options?.expectedVersion, targetVersion, pendingVersion)
    if (teamRules.hold(targetVersion)) {
      throw new Error('remote_update_not_available')
    }
    const result: RemoteServerUpdateInstallResult = {
      accepted: true,
      fromVersion: app.getVersion(),
      targetVersion,
      runtimeId
    }
    // No local window asked, so main must back up editors and save state before the restart.
    installs.request('remote')
    return result
  }

  private assertIdle(): void {
    const { feed, status, macStaging, handoff } = this.updater
    if (
      feed.isSelectingBuild ||
      macStaging.version !== null ||
      status.current.state === 'downloading' ||
      handoff.isRequested
    ) {
      throw new Error(
        translateMain(
          'updates.remoteUpdateBusy',
          'This server is already updating. Check again once it finishes.'
        )
      )
    }
  }
}
