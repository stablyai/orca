import { createRequire } from 'node:module'
import { app } from 'electron'
import { prestageBunAotRuntimeForUpdate } from '../../bun-runtime/bun-aot-runtime-lifecycle'
import { errorMessage } from '../../../shared/errors/error-message'
import type { ChangelogData, UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { isWindowsSignatureCheckUnavailableFailure } from '#shared/updater/updater-windows-signature-check'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { UpdateCheckSchedule } from '../checks/update-check-schedule'
import type { InstallHandoff } from '../install/install-handoff'
import type { InstallPreparation } from '../install/install-preparation'
import type { InstallRequests } from '../install/install-requests'
import type { MacStagingWatch } from '../install/mac-staging-watch'
import type { QuitTimeInstall } from '../install/quit-time-install'
import type { RequiredTeamRestart } from '../install/required-team-restart'
import { isExternallyManagedLinuxInstall } from '../linux-package/linux-update-package-type'
import { prepareThisProcessShipItStaging } from '../mac-install/shipit-leftover-recovery'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'
import type { UpdateFeed } from '../releases/update-feed'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { AvailableUpdate } from './available-update'
import { prepareElectronUpdaterProxySession } from './electron-updater-proxy-session'
import type { TeamUpdateRules } from './team-update-rules'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'
import {
  AUTO_DOWNLOAD_STALL_TIMEOUT_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  MAX_AUTO_DOWNLOAD_ATTEMPTS,
  recordUpdaterOutcome
} from './updater-state'

type DownloadCancellationToken = Parameters<
  ReturnType<UpdateFeed['autoUpdater']>['downloadUpdate']
>[0]

type ActiveDownload = {
  version: string
  automatic: boolean
  required: boolean
  settled: boolean
  stallTimer: ReturnType<typeof setTimeout> | null
  token: DownloadCancellationToken
}

function isDownloadCancellationToken(
  value: unknown
): value is NonNullable<DownloadCancellationToken> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'cancel' in value &&
    typeof value.cancel === 'function' &&
    'dispose' in value &&
    typeof value.dispose === 'function'
  )
}

function createDownloadCancellationToken(): DownloadCancellationToken {
  try {
    const updaterRequire = createRequire(require.resolve('electron-updater'))
    const runtime: unknown = updaterRequire('builder-util-runtime')
    if (
      typeof runtime === 'object' &&
      runtime !== null &&
      'CancellationToken' in runtime &&
      typeof runtime.CancellationToken === 'function'
    ) {
      const token: unknown = Reflect.construct(runtime.CancellationToken, [])
      return isDownloadCancellationToken(token) ? token : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

/** Offers a found update, downloads it, and passes a finished download on to be installed. */
export class UpdateDownloads {
  private readonly failedAutomaticAttempts = new Map<string, number>()
  private offeredChangelog: { version: string; changelog: ChangelogData | null } | null = null
  private activeDownload: ActiveDownload | null = null
  constructor(
    private readonly updater: {
      settings: Pick<UpdaterSettings, 'isAutomaticDownloadAndInstallEnabled'>
      feed: UpdateFeed
      available: AvailableUpdate
      check: Pick<UpdateCheckRun, 'launchPending' | 'queuedUserCheck'>
      status: UpdateStatusPublisher
      schedule: Pick<UpdateCheckSchedule, 'scheduleIn'>
      teamRules: TeamUpdateRules
      quitTimeInstall: QuitTimeInstall
      requiredRestart: Pick<RequiredTeamRestart, 'publishDownload'>
      macStaging: Pick<MacStagingWatch, 'finish' | 'version'>
      handoff: Pick<InstallHandoff, 'isAdmitted' | 'isRequested'>
      preparation: Pick<InstallPreparation, 'deferUnsupervisedServe'>
      installs: Pick<InstallRequests, 'request'>
    }
  ) {}

  publishOffer(
    offer: UpdateStatus,
    { eligible, backgroundCheck }: { eligible: boolean; backgroundCheck: boolean }
  ): void {
    const { available, check, status, teamRules, quitTimeInstall } = this.updater
    if (offer.state === 'available' && teamRules.hold(offer.version)) {
      return
    }
    const required = offer.state === 'available' && teamRules.requires(offer.version)
    if (offer.state === 'available') {
      this.offeredChangelog = { version: offer.version, changelog: offer.changelog }
      quitTimeInstall.applyToOffer(required)
    }
    available.setAutomaticOffer(
      eligible && backgroundCheck && offer.state === 'available' ? offer.version : null
    )
    const autoDownload =
      backgroundCheck &&
      check.queuedUserCheck === null &&
      offer.state === 'available' &&
      this.canDownloadAutomatically(offer.version)
    status.send(
      required
        ? { ...offer, ...teamRules.requiredStatusFields() }
        : autoDownload
          ? { ...offer, automaticDownload: true }
          : offer
    )
    if (required && offer.state === 'available' && !offer.externallyManaged) {
      this.download()
    } else if (autoDownload) {
      this.downloadOfferAutomatically()
    }
  }

  publishProgress(download: UpdateStatus): void {
    const { status, teamRules, requiredRestart, macStaging, handoff } = this.updater
    if (download.state === 'downloading') {
      if (this.activeDownload && !this.activeDownload.settled && this.activeDownload.automatic) {
        if (macStaging.version !== null) {
          this.clearStallTimer(this.activeDownload)
        } else if (download.version === this.activeDownload.version) {
          this.armStallTimer(this.activeDownload)
        }
      }
      if (teamRules.requires(download.version)) {
        status.send({ ...download, ...teamRules.requiredStatusFields() })
        return
      }
      status.send(download)
      return
    }
    if (download.state === 'downloaded') {
      macStaging.finish()
      if (
        this.activeDownload &&
        !this.activeDownload.settled &&
        this.activeDownload.version === download.version
      ) {
        const trigger = this.activeDownload.required
          ? 'team'
          : this.activeDownload.automatic
            ? 'background'
            : 'manual'
        this.clearActiveDownload(this.activeDownload)
        recordUpdaterOutcome({ stage: 'download', trigger, result: 'succeeded', reason: 'none' })
      }
      if (teamRules.hold(download.version)) {
        return
      }
      if (teamRules.requires(download.version)) {
        requiredRestart.publishDownload(download)
        return
      }
      if (handoff.isRequested) {
        return
      }
      // Keep interactive updates in 'downloaded' for 1-click Restart or install on normal quit.
      status.send(download)
      return
    }
    if ((download.state === 'idle' || download.state === 'not-available') && this.activeDownload) {
      this.clearActiveDownload(this.activeDownload)
    }
    status.send(download)
  }

  dispose(): void {
    if (this.activeDownload) {
      this.clearActiveDownload(this.activeDownload)
    }
  }

  downloadOfferAutomatically(): void {
    const { check, status } = this.updater
    if (
      !check.launchPending &&
      status.current.state === 'available' &&
      this.canDownloadAutomatically(status.current.version)
    ) {
      this.download(true)
    }
  }

  private hasExhaustedAutomaticDownloads(version: string): boolean {
    return (this.failedAutomaticAttempts.get(version) ?? 0) >= MAX_AUTO_DOWNLOAD_ATTEMPTS
  }

  private canDownloadAutomatically(version: string): boolean {
    const { settings, feed, available, quitTimeInstall } = this.updater
    return (
      app.isPackaged &&
      settings.isAutomaticDownloadAndInstallEnabled() &&
      quitTimeInstall.isSupported &&
      available.isAutomaticOffer(version) &&
      !this.hasExhaustedAutomaticDownloads(version) &&
      feed.isRoutine
    )
  }

  private clearStallTimer(attempt: ActiveDownload): void {
    if (attempt.stallTimer) {
      clearTimeout(attempt.stallTimer)
      attempt.stallTimer = null
    }
  }

  private clearActiveDownload(attempt: ActiveDownload): void {
    attempt.settled = true
    this.clearStallTimer(attempt)
    attempt.token?.dispose()
    if (this.activeDownload === attempt) {
      this.activeDownload = null
    }
  }

  private armStallTimer(attempt: ActiveDownload): void {
    this.clearStallTimer(attempt)
    attempt.stallTimer = setTimeout(() => {
      if (attempt.settled || this.activeDownload !== attempt) {
        return
      }
      attempt.token?.cancel()
      this.failAutomaticDownload(attempt, 'download_stalled')
    }, AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    attempt.stallTimer.unref?.()
  }

  private failAutomaticDownload(
    attempt: ActiveDownload,
    reason: 'download_stalled' | 'download_error' | 'signature_check_blocked'
  ): void {
    this.clearActiveDownload(attempt)
    this.failedAutomaticAttempts.set(
      attempt.version,
      (this.failedAutomaticAttempts.get(attempt.version) ?? 0) + 1
    )
    recordUpdaterOutcome({
      stage: 'download',
      trigger: 'background',
      result: 'failed',
      reason
    })
    // Clear automaticDownload flag before restoring the manual 'available' offer so it stays usable.
    this.updater.available.beginDownload(attempt.version, false)
    this.updater.available.endDownload()
    const changelog =
      this.offeredChangelog?.version === attempt.version ? this.offeredChangelog.changelog : null
    this.updater.status.send({ state: 'available', version: attempt.version, changelog })
  }

  download(automatic = false): void {
    const {
      feed,
      available,
      status,
      schedule,
      teamRules,
      quitTimeInstall,
      macStaging,
      handoff,
      preparation
    } = this.updater
    if (
      feed.isSelectingBuild ||
      handoff.isAdmitted ||
      macStaging.version !== null ||
      available.isDownloadInFlight
    ) {
      return
    }
    // Retain the available version after errors so Retry Download still works.
    const canStart =
      status.current.state === 'available' ||
      (status.current.state === 'error' && available.isInstallable())
    if (!canStart) {
      return
    }
    const version =
      status.current.state === 'available' ? status.current.version : available.version
    if (!version || teamRules.hold(version)) {
      return
    }
    if (automatic && this.hasExhaustedAutomaticDownloads(version)) {
      return
    }
    const recordOutcome = (
      result: 'succeeded' | 'failed' | 'deferred',
      reason:
        | 'none'
        | 'download_stalled'
        | 'download_error'
        | 'externally_managed'
        | 'signature_check_blocked'
        | 'serve_unsupervised',
      isRequired = false,
      isAuto = automatic
    ) =>
      recordUpdaterOutcome({
        stage: 'download',
        trigger: isRequired ? 'team' : isAuto ? 'background' : 'manual',
        result,
        reason
      })
    // Enforce host installability in main for older renderers and direct IPC callers.
    if (isExternallyManagedLinuxInstall()) {
      recordUpdaterLifecycle('linux_package_externally_managed_download_blocked', {
        version
      })
      recordOutcome('deferred', 'externally_managed')
      // A refused Linux pin still owns the release feed; unwind it or background checks remain disabled.
      available.clear()
      feed.restoreRelease()
      status.send({
        state: 'error',
        ...updaterCodedMessage('linuxPackageExternallyManaged'),
        version,
        retryable: false
      })
      return
    }
    const required = teamRules.requires(version)
    if (preparation.deferUnsupervisedServe('download', version)) {
      recordOutcome('deferred', 'serve_unsupervised', required)
      return
    }
    macStaging.finish()
    if (this.activeDownload) {
      this.clearActiveDownload(this.activeDownload)
    }
    const attempt: ActiveDownload = {
      version,
      automatic,
      required,
      settled: false,
      stallTimer: null,
      token: automatic && !required ? createDownloadCancellationToken() : undefined
    }
    this.activeDownload = attempt
    available.beginDownload(version, automatic)
    const localBuildDownload = feed.source === 'local'
    beginMacUpdateDownload()
    // Acknowledge acceptance before setup delays progress events so the card responds immediately.
    status.send({
      state: 'downloading',
      percent: 0,
      version,
      ...(required ? teamRules.requiredStatusFields() : {})
    })
    if (automatic && !required) {
      this.armStallTimer(attempt)
    }
    const startDownload = async (): Promise<void> => {
      if (attempt.settled || this.activeDownload !== attempt) {
        return
      }
      if (teamRules.hold(version)) {
        this.clearActiveDownload(attempt)
        available.endDownload()
        return
      }
      void prestageBunAotRuntimeForUpdate(version)
      try {
        prepareElectronUpdaterProxySession()
        await (attempt.token
          ? feed.autoUpdater().downloadUpdate(attempt.token)
          : feed.autoUpdater().downloadUpdate())
      } catch (err) {
        if (attempt.settled || this.activeDownload !== attempt) {
          return
        }
        const message = errorMessage(err)
        const reason = isWindowsSignatureCheckUnavailableFailure(message)
          ? 'signature_check_blocked'
          : 'download_error'
        if (attempt.automatic && !attempt.required) {
          this.failAutomaticDownload(attempt, reason)
          return
        }
        this.clearActiveDownload(attempt)
        available.endDownload()
        if (localBuildDownload) {
          status.sendLocalBuildError(message)
        } else {
          recordOutcome('failed', reason, attempt.required, attempt.automatic)
          status.sendError(message)
          if (teamRules.requires(version)) {
            schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
          }
        }
      }
    }
    // Prepare before download because Squirrel stages on completion unless staging is deferred to install.
    const preparingStaging = quitTimeInstall.isMacStagingDeferred()
      ? null
      : prepareThisProcessShipItStaging()
    if (preparingStaging) {
      void preparingStaging.then(startDownload)
    } else {
      void startDownload()
    }
  }
}
