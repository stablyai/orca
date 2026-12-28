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
  createDownloadCancellationToken,
  recordUpdaterOutcome,
  type DownloadCancellationToken
} from './updater-state'

type ActiveDownload = {
  id: number
  version: string
  automatic: boolean
  required: boolean
  localBuild: boolean
  pinnedBuild: boolean
  hasStallWatchdog: boolean
  waitingForPriorTransfer: boolean
  settled: boolean
  lastTransferred: number
  lastPercent: number
  stallTimer: ReturnType<typeof setTimeout> | null
  token: DownloadCancellationToken
}

function classifyDownloadError(err: unknown): {
  message: string
  reason: 'signature_check_blocked' | 'download_error'
} {
  const message = errorMessage(err)
  return {
    message,
    reason: isWindowsSignatureCheckUnavailableFailure(message)
      ? 'signature_check_blocked'
      : 'download_error'
  }
}

/** Offers a found update, downloads it, and passes a finished download on to be installed. */
export class UpdateDownloads {
  private nextAttemptId = 0
  private failedAutomaticAttempt: { version: string; count: number } | null = null
  private offeredChangelog: { version: string; changelog: ChangelogData | null } | null = null
  private activeDownload: ActiveDownload | null = null
  private pendingUnderlyingTransfer: { promise: Promise<unknown> } | null = null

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
    if (offer.state === 'available') {
      if (this.failedAutomaticAttempt && this.failedAutomaticAttempt.version !== offer.version) {
        this.failedAutomaticAttempt = null
      }
      if (teamRules.hold(offer.version)) {
        return
      }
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

  hasActiveDownloadAttempt(): boolean {
    return (
      this.activeDownload !== null &&
      !this.activeDownload.settled &&
      !this.activeDownload.waitingForPriorTransfer
    )
  }

  publishDownloadProgress(version: string, percent: number, transferred: number): void {
    this.publishProgress({ state: 'downloading', percent, version }, transferred)
  }

  publishProgress(download: UpdateStatus, transferred?: number): void {
    const { status, teamRules, requiredRestart, macStaging, handoff } = this.updater
    if (download.state === 'downloading') {
      if (!this.acceptDownloadingUpdate(download, transferred)) {
        return
      }
      status.send(
        teamRules.requires(download.version)
          ? { ...download, ...teamRules.requiredStatusFields() }
          : download
      )
      return
    }
    if (download.state === 'downloaded') {
      macStaging.finish()
      if (teamRules.hold(download.version)) {
        return
      }
      this.failedAutomaticAttempt = null
      const attempt = this.activeDownload
      if (attempt && !attempt.settled && attempt.version === download.version) {
        const trigger = attempt.required ? 'team' : attempt.automatic ? 'background' : 'manual'
        this.clearActiveDownload(attempt)
        recordUpdaterOutcome({ stage: 'download', trigger, result: 'succeeded', reason: 'none' })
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
      this.invalidateActiveAttempt()
    }
    status.send(download)
  }

  /** Settles event-only download failures (e.g. macOS Squirrel errors after HTTP finish) once. */
  handleDownloadErrorEvent(err: unknown): boolean {
    const attempt = this.activeDownload
    if (!attempt || attempt.settled) {
      return false
    }
    if (attempt.waitingForPriorTransfer) {
      return true
    }
    const { message, reason } = classifyDownloadError(err)
    this.settleAttemptFailure(attempt, reason, message)
    return true
  }

  invalidateActiveAttempt(): void {
    this.nextAttemptId += 1
    if (this.activeDownload) {
      const attempt = this.activeDownload
      attempt.token?.cancel()
      this.clearActiveDownload(attempt)
    }
    this.updater.available.endDownload()
  }

  dispose(): void {
    this.invalidateActiveAttempt()
    this.failedAutomaticAttempt = null
    this.offeredChangelog = null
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

  private acceptDownloadingUpdate(
    download: Extract<UpdateStatus, { state: 'downloading' }>,
    transferred?: number
  ): boolean {
    const { macStaging } = this.updater
    if (macStaging.version !== null && transferred === undefined) {
      if (this.activeDownload && !this.activeDownload.settled) {
        this.clearStallTimer(this.activeDownload)
      }
      return true
    }
    const attempt = this.activeDownload
    if (
      !attempt ||
      attempt.settled ||
      attempt.waitingForPriorTransfer ||
      attempt.version !== download.version ||
      (transferred !== undefined && transferred <= attempt.lastTransferred)
    ) {
      return false
    }
    const advanced = transferred !== undefined ? true : download.percent > attempt.lastPercent
    if (transferred !== undefined) {
      attempt.lastTransferred = transferred
    }
    if (download.percent > attempt.lastPercent) {
      attempt.lastPercent = download.percent
    }
    if (macStaging.version !== null) {
      this.clearStallTimer(attempt)
    } else if (advanced && attempt.hasStallWatchdog) {
      this.armStallTimer(attempt)
    }
    return true
  }

  private hasExhaustedAutomaticDownloads(version: string): boolean {
    return (
      this.failedAutomaticAttempt?.version === version &&
      this.failedAutomaticAttempt.count >= MAX_AUTO_DOWNLOAD_ATTEMPTS
    )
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

  private isAttemptActive(attempt: ActiveDownload): boolean {
    return (
      !attempt.settled &&
      this.activeDownload?.id === attempt.id &&
      this.nextAttemptId === attempt.id
    )
  }

  private clearStallTimer(attempt: ActiveDownload): void {
    if (!attempt.stallTimer) {
      return
    }
    clearTimeout(attempt.stallTimer)
    attempt.stallTimer = null
  }

  private clearActiveDownload(attempt: ActiveDownload): void {
    attempt.settled = true
    this.clearStallTimer(attempt)
    this.updater.macStaging.finish()
    attempt.token?.dispose()
    if (this.activeDownload === attempt) {
      this.activeDownload = null
    }
  }

  private armStallTimer(attempt: ActiveDownload): void {
    this.clearStallTimer(attempt)
    attempt.stallTimer = setTimeout(() => {
      if (!this.isAttemptActive(attempt)) {
        return
      }
      attempt.token?.cancel()
      this.settleAttemptFailure(attempt, 'download_stalled')
    }, AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    attempt.stallTimer.unref?.()
  }

  private settleAttemptFailure(
    attempt: ActiveDownload,
    reason: 'download_stalled' | 'download_error' | 'signature_check_blocked',
    message?: string
  ): void {
    if (!this.isAttemptActive(attempt)) {
      return
    }
    const { available, feed, schedule, status, teamRules } = this.updater
    this.clearActiveDownload(attempt)
    if (available.version !== attempt.version || !teamRules.allows(attempt.version)) {
      available.endDownload()
      return
    }
    if (attempt.automatic && !attempt.required) {
      const count =
        this.failedAutomaticAttempt?.version === attempt.version
          ? this.failedAutomaticAttempt.count + 1
          : 1
      this.failedAutomaticAttempt = { version: attempt.version, count }
      recordUpdaterOutcome({ stage: 'download', trigger: 'background', result: 'failed', reason })
      // Clear automaticDownload flag before restoring the manual 'available' offer so it stays usable.
      available.beginDownload(attempt.version, false)
      available.endDownload()
      const changelog =
        this.offeredChangelog?.version === attempt.version ? this.offeredChangelog.changelog : null
      status.send({ state: 'available', version: attempt.version, changelog })
      return
    }
    available.endDownload()
    const resolvedMessage =
      message ??
      (reason === 'download_stalled'
        ? 'Update download timed out. Try again in a few minutes.'
        : 'Unknown error')
    if (attempt.localBuild) {
      status.sendLocalBuildError(resolvedMessage)
      return
    }
    recordUpdaterOutcome({
      stage: 'download',
      trigger: attempt.required ? 'team' : 'manual',
      result: 'failed',
      reason
    })
    status.sendError(resolvedMessage)
    if (attempt.pinnedBuild) {
      feed.restoreRelease()
    }
    if (teamRules.requires(attempt.version)) {
      schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
  }

  download(automatic = false): void {
    const {
      feed,
      available,
      status,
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
      available.isDownloadInFlight ||
      (automatic && this.pendingUnderlyingTransfer !== null)
    ) {
      return
    }
    // Retain the available version after errors so Retry Download still works.
    const canStart =
      status.current.state === 'available' ||
      (status.current.state === 'error' && available.isInstallable())
    const version =
      status.current.state === 'available' ? status.current.version : available.version
    if (
      !canStart ||
      !version ||
      teamRules.hold(version) ||
      (automatic && this.hasExhaustedAutomaticDownloads(version))
    ) {
      return
    }
    const trigger = (isRequired = false) =>
      isRequired ? 'team' : automatic ? 'background' : 'manual'
    // Enforce host installability in main for older renderers and direct IPC callers.
    if (isExternallyManagedLinuxInstall()) {
      recordUpdaterLifecycle('linux_package_externally_managed_download_blocked', { version })
      recordUpdaterOutcome({
        stage: 'download',
        trigger: trigger(),
        result: 'deferred',
        reason: 'externally_managed'
      })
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
      recordUpdaterOutcome({
        stage: 'download',
        trigger: trigger(required),
        result: 'deferred',
        reason: 'serve_unsupervised'
      })
      return
    }
    macStaging.finish()
    if (this.activeDownload) {
      this.invalidateActiveAttempt()
    }
    const priorTransfer = this.pendingUnderlyingTransfer
    const hasStallWatchdog = (automatic && !required) || priorTransfer !== null
    this.nextAttemptId += 1
    const attempt: ActiveDownload = {
      id: this.nextAttemptId,
      version,
      automatic,
      required,
      localBuild: feed.source === 'local',
      pinnedBuild: feed.isPinnedBuild,
      hasStallWatchdog,
      waitingForPriorTransfer: priorTransfer !== null,
      settled: false,
      lastTransferred: 0,
      lastPercent: 0,
      stallTimer: null,
      token: hasStallWatchdog ? createDownloadCancellationToken() : undefined
    }
    this.activeDownload = attempt
    available.beginDownload(version, automatic)
    beginMacUpdateDownload()
    // Acknowledge acceptance before setup delays progress events so the card responds immediately.
    status.send({
      state: 'downloading',
      percent: 0,
      version,
      ...(required ? teamRules.requiredStatusFields() : {})
    })
    if (hasStallWatchdog) {
      this.armStallTimer(attempt)
    }
    const runAttempt = () => void this.runDownloadAttempt(attempt, priorTransfer)
    // Prepare before download because Squirrel stages on completion unless staging is deferred to install.
    const preparingStaging = quitTimeInstall.isMacStagingDeferred()
      ? null
      : prepareThisProcessShipItStaging()
    if (preparingStaging) {
      void preparingStaging.then(runAttempt)
    } else {
      runAttempt()
    }
  }

  private async runDownloadAttempt(
    attempt: ActiveDownload,
    priorTransfer: { promise: Promise<unknown> } | null
  ): Promise<void> {
    const { feed, available, teamRules } = this.updater
    if (!this.isAttemptActive(attempt)) {
      return
    }
    if (priorTransfer) {
      await priorTransfer.promise.catch(() => {})
      if (!this.isAttemptActive(attempt)) {
        return
      }
      attempt.waitingForPriorTransfer = false
    }
    if (teamRules.hold(attempt.version)) {
      this.clearActiveDownload(attempt)
      available.endDownload()
      return
    }
    void prestageBunAotRuntimeForUpdate(attempt.version)
    try {
      prepareElectronUpdaterProxySession()
      const updater = feed.autoUpdater()
      const downloadPromise = attempt.token
        ? updater.downloadUpdate(attempt.token)
        : updater.downloadUpdate()
      const transfer = { promise: downloadPromise }
      this.pendingUnderlyingTransfer = transfer
      try {
        await downloadPromise
      } finally {
        if (this.pendingUnderlyingTransfer === transfer) {
          this.pendingUnderlyingTransfer = null
        }
      }
    } catch (err) {
      if (!this.isAttemptActive(attempt)) {
        return
      }
      const { message, reason } = classifyDownloadError(err)
      this.settleAttemptFailure(attempt, reason, message)
    }
  }
}
