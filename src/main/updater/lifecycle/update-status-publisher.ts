import { app, type BrowserWindow } from 'electron'
import { broadcastToFullWindowsOrFallback } from '../../host/full-window-broadcast-port'
import {
  compareVersions,
  isMissingReleaseArtifactFailure,
  statusesEqual
} from '../releases/updater-fallback'
import { isWindowsSignatureCheckUnavailableFailure } from '#shared/updater/updater-windows-signature-check'
import type { UpdateCheckOptions, UpdateStatus } from '#shared/updater/update-status-types'
import type { UpdaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { UpdateCheckRun } from '../checks/update-check-run'
import { getRetainedLinuxPackageManualInstallStatus } from '../linux-package/linux-package-downloaded-status'
import { isMacInstallerReady } from '../mac-install/updater-mac-install'
import type { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'
import type { UpdateFeed } from '../releases/update-feed'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { AvailableUpdate } from './available-update'
import type { UpdaterSettings } from './updater-settings'

/** The update status Orca shows, and what every change to it settles. */
export class UpdateStatusPublisher {
  private mainWindowSource: () => BrowserWindow | null = () => null
  private status: UpdateStatus = { state: 'idle' }

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      available: AvailableUpdate
      check: UpdateCheckRun
      nudges: UpdateNudgeCampaign
      checkFromMenu: (options: UpdateCheckOptions) => void
    }
  ) {}

  get getMainWindow(): () => BrowserWindow | null {
    return this.mainWindowSource
  }

  connectWindow(getMainWindow: () => BrowserWindow | null): void {
    this.mainWindowSource = getMainWindow
  }

  get current(): UpdateStatus {
    return this.status
  }

  /** Every full window shows the same update; the main window is covered even before it registers. */
  notifyWindow(channel: `updater:${string}`, ...args: unknown[]): void {
    try {
      broadcastToFullWindowsOrFallback(this.mainWindowSource(), channel, ...args)
    } catch {
      // Native teardown can race the guards; delivery must not interrupt updater progress.
    }
  }

  /** `force` re-delivers a status the renderer must not miss even when it repeats the current one. */
  send(status: UpdateStatus, options?: { force?: boolean }): void {
    const { available, check, nudges } = this.updater
    const queuedUserCheck = check.queuedUserCheck
    const shouldLaunchQueuedUserCheck =
      queuedUserCheck !== null &&
      (status.state === 'idle' ||
        status.state === 'not-available' ||
        status.state === 'available' ||
        status.state === 'error')
    nudges.settleOutcome(status.state, check.publishingWindowLastGood !== null)

    const decoratedStatus = this.decorate(status)

    if (status.state !== 'checking') {
      check.attempts.finish()
    }

    if (
      status.state === 'idle' ||
      status.state === 'not-available' ||
      status.state === 'available' ||
      status.state === 'error'
    ) {
      check.endPublishingWindow()
    }

    // Release the duplicate guard after the download-start transition.
    if (
      decoratedStatus.state === 'downloading' ||
      decoratedStatus.state === 'error' ||
      decoratedStatus.state === 'idle'
    ) {
      available.endDownload()
    }
    if (shouldLaunchQueuedUserCheck) {
      // Deliver forced status before a queued check starts the next cycle.
      if (options?.force) {
        this.status = decoratedStatus
        this.notifyWindow('updater:status', decoratedStatus)
      }
      this.launchQueuedUserCheck(queuedUserCheck)
      return
    }
    if (!options?.force && statusesEqual(this.status, decoratedStatus)) {
      return
    }
    this.status = decoratedStatus
    this.notifyWindow('updater:status', decoratedStatus)
  }

  sendError(
    failure: string | UpdaterCodedMessage,
    userInitiated?: boolean,
    sourceError?: unknown
  ): void {
    const coded = typeof failure === 'string' ? { message: failure } : failure
    const { message } = coded
    if (
      this.status.state === 'error' &&
      this.status.message === message &&
      this.status.userInitiated === userInitiated
    ) {
      return
    }
    // Measure AV/EDR-blocked signature checks before changing updater policy.
    if (isWindowsSignatureCheckUnavailableFailure(message)) {
      recordUpdaterLifecycle('windows_signature_check_blocked', undefined, {
        level: 'warn',
        message: 'Windows update signature check could not run'
      })
    }
    const failedDownload = this.status.state === 'downloading' ? this.status : null
    if (failedDownload && isMissingReleaseArtifactFailure(message, sourceError)) {
      this.updater.available.markMissingArtifact()
    }
    // Restoring the ordinary feed after a pinned failure revokes downgrade permission.
    const downgrade =
      failedDownload &&
      this.updater.feed.isPinnedBuild &&
      compareVersions(failedDownload.version, app.getVersion()) < 0
    this.send({
      state: 'error',
      ...coded,
      userInitiated,
      ...(failedDownload ? { failurePhase: 'download', version: failedDownload.version } : {}),
      ...(downgrade ? { retryable: false } : {})
    })
  }

  /** Retain the distro-package manual-install card when settling a check; ordinary status would erase it. */
  sendSettledCheck(status: UpdateStatus): void {
    const retainedStatus = getRetainedLinuxPackageManualInstallStatus()
    if (retainedStatus) {
      this.send(retainedStatus)
    } else if (status.state === 'error') {
      const { message, messageCode, messageParams } = status
      this.sendError(
        {
          message,
          ...(messageCode === undefined ? {} : { messageCode }),
          ...(messageParams === undefined ? {} : { messageParams })
        },
        status.userInitiated
      )
    } else {
      this.send(status)
    }
  }

  /** Reports a failed local build and goes back to the release feed. */
  sendLocalBuildError(failure: string | UpdaterCodedMessage, userInitiated?: boolean): void {
    const coded = typeof failure === 'string' ? { message: failure } : failure
    this.updater.available.clear()
    if (
      this.status.state !== 'error' ||
      this.status.message !== coded.message ||
      this.status.userInitiated !== userInitiated ||
      this.status.source !== 'local'
    ) {
      this.send({ state: 'error', ...coded, userInitiated, source: 'local' })
    }
    this.updater.feed.restoreRelease()
  }

  pendingInstallVersion(): string {
    if (this.updater.available.version) {
      return this.updater.available.version
    }
    if (this.status.state === 'downloading' || this.status.state === 'downloaded') {
      return this.status.version
    }
    if (this.status.state === 'error' && this.status.recovery?.kind === 'linux-package-install') {
      return this.status.recovery.version
    }
    return ''
  }

  installsOnNormalQuit(version: string): boolean {
    const { settings, feed, available } = this.updater
    return (
      process.platform === 'darwin' &&
      settings.installMode === 'interactive' &&
      feed.loadedUpdater?.autoInstallOnAppQuit === true &&
      available.version === version &&
      isMacInstallerReady(version)
    )
  }

  private decorate(status: UpdateStatus): UpdateStatus {
    const { feed, available, nudges } = this.updater
    const preparedStatus: UpdateStatus =
      status.state === 'downloaded' && this.installsOnNormalQuit(status.version)
        ? { ...status, installOnQuit: true }
        : status
    const sourcedStatus: UpdateStatus =
      feed.source === 'release'
        ? this.withDelayedUpdate(preparedStatus)
        : { ...preparedStatus, source: feed.source }
    return nudges.decorate(
      'version' in sourcedStatus &&
        !(
          sourcedStatus.state === 'error' &&
          sourcedStatus.failurePhase === 'download' &&
          sourcedStatus.messageCode !== 'macStagingTimeout'
        ) &&
        available.isAutomaticDownload(sourcedStatus.version)
        ? { ...sourcedStatus, automaticDownload: true }
        : sourcedStatus
    )
  }

  private withDelayedUpdate(status: UpdateStatus): UpdateStatus {
    const { delayedUpdate } = this.updater.check
    if (status.state !== 'not-available' || !delayedUpdate || status.delayedUpdate) {
      return status
    }
    return { ...status, delayedUpdate }
  }

  private launchQueuedUserCheck(options: UpdateCheckOptions): void {
    this.updater.check.clearQueuedUserCheck()
    setTimeout(() => {
      // Wait one tick for electron-updater to clear its promise or the modifier check dedupes into the stable check.
      if (this.status.state === 'checking') {
        this.status = { state: 'idle' }
      }
      this.updater.checkFromMenu(options)
    }, 0)
  }
}
