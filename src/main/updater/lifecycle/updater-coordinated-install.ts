import { app } from 'electron'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { probeExternallyManagedLinuxInstall } from '../linux-package/linux-update-package-type'
import { compareVersions } from '../releases/updater-fallback'
import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { isHeldForDaemonProtocol } from '../releases/updater-daemon-protocol-hold'
import {
  fetchNewerReleaseTagsWithReadiness,
  normalizeTagToVersion,
  type FetchNewerReleaseTagsResult
} from '../releases/updater-prerelease-feed'
import { getPlatformManifestStatus } from '../releases/updater-release-readiness'
import { HwWorkCoordinatedUpdate } from './hw-work-coordinated-update'
import { UpdaterCheckState } from './updater-check-state'

export abstract class UpdaterCoordinatedInstall extends UpdaterCheckState {
  private hwWorkStartup: Promise<void> | undefined

  protected configureHwWorkUpdate(): void {
    const program = process.env.ORCA_HW_WORK_UPDATE_PROGRAM
    if (program === undefined || this.updateInstallMode !== 'interactive' || this.hwWorkUpdate) {
      return
    }
    this.hwWorkUpdate = HwWorkCoordinatedUpdate.fromProgram(app.getPath('userData'), program)
    this.hwWorkStartup = this.hwWorkUpdate.reconcile(app.getVersion()).catch(() => {
      this.sendInstallFailureStatus({
        state: 'error',
        message: 'The Orca and HW-work update could not be verified. The versions may differ.'
      })
    })
  }

  protected async fetchEligibleReleaseTags(
    current: string,
    options: NonNullable<Parameters<typeof fetchNewerReleaseTagsWithReadiness>[2]>
  ): Promise<FetchNewerReleaseTagsResult & { shared?: true }> {
    const attemptId = this.activeUpdateCheckAttemptId
    const coordinated =
      this.hwWorkUpdate &&
      !options.includePrerelease &&
      !options.releaseFilter &&
      !(await probeExternallyManagedLinuxInstall())
    const result = await fetchNewerReleaseTagsWithReadiness(
      current,
      coordinated ? 6 : options.includePrerelease ? 2 : 1,
      options
    )
    if (
      !coordinated ||
      attemptId === null ||
      !this.isActiveUpdateCheckAttempt(attemptId) ||
      (options.minReleaseAgeMs && !result.releaseDelay)
    ) {
      return result
    }
    if (result.state === 'unavailable') {
      throw new Error('Desktop release feed unavailable')
    }
    const tags =
      result.state === 'not-ready' && result.lastGoodTag ? [result.lastGoodTag] : result.tags
    const tag = await this.selectHwWorkRelease(tags, options.minimumVersion, attemptId)
    if (!tag && result.state === 'no-newer') {
      return { ...result, shared: true }
    }
    return {
      tags: tag ? [tag] : [],
      state: tag ? 'ready' : 'no-newer',
      releaseDelay: result.releaseDelay,
      shared: true
    }
  }

  private async selectHwWorkRelease(
    tags: string[],
    minimum: string | undefined,
    attemptId: number
  ): Promise<string | null> {
    const updater = this.hwWorkUpdate
    if (!updater) {
      return null
    }
    await this.hwWorkStartup
    const current = app.getVersion()
    if (!/^\d+\.\d+\.\d+$/.test(current)) {
      throw new Error('HW-work synchronization requires a stable desktop release')
    }
    const pending = await updater.pendingDesktopVersion(current)
    if (pending) {
      const pinnedTag = `v${pending}`
      const manifest = await getPlatformManifestStatus(pinnedTag)
      if (
        (minimum && compareVersions(pending, minimum) < 0) ||
        manifest.readiness !== 'ready' ||
        isHeldForDaemonProtocol(current, PROTOCOL_VERSION, pending, manifest)
      ) {
        throw new Error('The interrupted HW-work update needs its original desktop installer')
      }
      return pinnedTag
    }
    const newerTags = tags.filter((tag) => compareVersions(normalizeTagToVersion(tag), current) > 0)
    for (const tag of newerTags) {
      if (!this.isActiveUpdateCheckAttempt(attemptId)) {
        return null
      }
      if (await updater.supports(normalizeTagToVersion(tag))) {
        return tag
      }
    }
    if (minimum && compareVersions(current, minimum) < 0) {
      throw new Error('HW-work does not support the required desktop release')
    }
    if (this.getSettledCheckUserInitiated()) {
      if (!(await updater.supports(current))) {
        throw new Error('HW-work cannot verify a compatible stable release')
      }
      if (!this.isActiveUpdateCheckAttempt(attemptId)) {
        return null
      }
      // Once a cutover can start, the adapter and its journal own the timeout.
      this.clearUpdateCheckStallTimer()
      await updater.alignRunningDesktop(current)
    } else if (newerTags.length) {
      throw new Error('No compatible stable release is available on HW-work')
    }
    return null
  }

  protected async verifyHwWorkForInstall(version: string): Promise<boolean> {
    if (!this.hwWorkUpdate) {
      return true
    }
    try {
      if (
        this.activeUpdateSource !== 'release' ||
        this.isPinnedBuildActive ||
        this.coordinatedDownloadedVersion !== version
      ) {
        throw new Error('HW-work requires a downloaded stable release')
      }
      await this.hwWorkStartup
      await this.hwWorkUpdate.allowDesktopInstall(app.getVersion(), version)
      return true
    } catch (error) {
      recordUpdaterLifecycle('hw_work_update_held', {
        version,
        errorType: error instanceof Error ? error.name : typeof error
      })
      this.resetQuitForUpdateState()
      this.sendInstallFailureStatus({
        state: 'error',
        version,
        retryAction: 'install',
        message: 'The update is on hold until HW-work can safely run the same release.'
      })
      return false
    }
  }

  protected abstract resetQuitForUpdateState(): void
  protected abstract sendInstallFailureStatus(status: UpdateStatus): void
}
