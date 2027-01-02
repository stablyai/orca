import { app } from 'electron'
import { prestageBunAotRuntimeForUpdate } from '../../bun-runtime/bun-aot-runtime-lifecycle'
import type {
  ChangelogData,
  UpdateCheckOptions,
  UpdateStatus
} from '#shared/updater/update-status-types'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { UpdateCheckSchedule } from '../checks/update-check-schedule'
import type { AutomaticIdleRestart } from '../install/automatic-idle-restart'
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
import { isPerfPrereleaseTag } from '../releases/updater-prerelease-feed'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { AvailableUpdate } from './available-update'
import { prepareElectronUpdaterProxySession } from './electron-updater-proxy-session'
import { isMeteredNetwork, MeteredDownloadGate } from './metered-network'
import type { TeamUpdateRules } from './team-update-rules'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'
import {
  classifyDownloadError,
  createActiveDownload,
  evaluateDownloadingProgress,
  recordDownloadOutcome,
  type ActiveDownload
} from './update-download-attempt'
import {
  AUTO_DOWNLOAD_STALL_TIMEOUT_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  MAX_AUTO_DOWNLOAD_ATTEMPTS
} from './updater-state'

/** Offers a found update, downloads it, and passes a finished download on to be installed. */
export class UpdateDownloads {
  private checkingLinuxInstallabilityGeneration: number | null = null
  private nextAttemptId = 0
  private failedAutomaticAttempt: { version: string; count: number } | null = null
  private offeredChangelog: { version: string; changelog: ChangelogData | null } | null = null
  private activeDownload: ActiveDownload | null = null
  private activeNativeDownload: ActiveDownload | null = null
  private pendingRetry: ActiveDownload | null = null
  private readonly metered = new MeteredDownloadGate(() => isMeteredNetwork())

  constructor(
    private readonly updater: {
      settings: Pick<
        UpdaterSettings,
        'isAutomaticDownloadAndInstallEnabled' | 'areAutomaticUpdatesKnown'
      >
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
      automaticIdleRestart?: Pick<AutomaticIdleRestart, 'cancel' | 'onDownloaded'>
      recheck: (options?: UpdateCheckOptions) => void
    }
  ) {}

  publishOffer(
    offer: UpdateStatus,
    { eligible, backgroundCheck }: { eligible: boolean; backgroundCheck: boolean }
  ): void {
    const { available, check, status, teamRules, quitTimeInstall } = this.updater
    let required = false
    if (offer.state === 'available') {
      this.updater.automaticIdleRestart?.cancel({ clearHeldStatus: false })
      if (this.failedAutomaticAttempt?.version !== offer.version) {
        this.failedAutomaticAttempt = null
      }
      this.metered.syncOffer(offer.version)
      if (teamRules.hold(offer.version)) {
        return
      }
      required = teamRules.requires(offer.version)
      this.offeredChangelog = { version: offer.version, changelog: offer.changelog }
      quitTimeInstall.applyToOffer(required)
    }
    const isAvail = offer.state === 'available'
    const autoEligible = isAvail && !offer.externallyManaged
    available.setAutomaticOffer(eligible && backgroundCheck && autoEligible ? offer.version : null)
    const canAuto = backgroundCheck && check.queuedUserCheck === null && autoEligible
    const autoDownload = canAuto && this.canDownloadAutomatically(offer.version)
    status.send(
      required
        ? { ...offer, ...teamRules.requiredStatusFields() }
        : autoDownload && !this.metered.wasDeferred(offer.version)
          ? { ...offer, automaticDownload: true }
          : offer
    )
    if (required && autoEligible && this.updater.settings.areAutomaticUpdatesKnown()) {
      this.download()
    } else if (autoDownload) {
      this.downloadOfferAutomatically()
    }
  }

  hasActiveDownloadAttempt(): boolean {
    return this.activeDownload !== null && !this.activeDownload.waitingForPriorTransfer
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
      this.metered.clear()
      const attempt = this.activeDownload
      if (attempt && attempt.version === download.version) {
        this.clearActiveDownload(attempt)
        recordDownloadOutcome(attempt.automatic, attempt.required, 'succeeded', 'none')
      }
      if (teamRules.requires(download.version)) {
        this.updater.automaticIdleRestart?.cancel({ clearHeldStatus: false })
        requiredRestart.publishDownload(download)
        return
      }
      if (!handoff.isRequested) {
        status.send(download)
      }
      if (this.updater.available.isAutomaticDownload(download.version)) {
        this.updater.automaticIdleRestart?.onDownloaded(download.version)
      }
      return
    }
    const { state } = download
    if (state === 'error' && download.recovery?.kind === 'linux-package-install') {
      if (this.activeDownload) {
        this.clearActiveDownload(this.activeDownload)
      }
      this.metered.cancelProbe()
    } else if (
      (this.activeDownload || this.metered.hasPendingProbe()) &&
      (state === 'idle' || state === 'not-available' || state === 'error')
    ) {
      this.invalidateActiveAttempt()
    }
    status.send(download)
  }

  /** Settles event-only download failures (e.g. macOS Squirrel errors after HTTP finish) once. */
  handleDownloadErrorEvent(err: unknown): boolean {
    const attempt = this.activeDownload
    if (!attempt) {
      return false
    }
    if (!attempt.waitingForPriorTransfer) {
      this.settleDownloadError(attempt, err)
    }
    return true
  }

  invalidateActiveAttempt(): void {
    this.nextAttemptId += 1
    this.metered.cancelProbe()
    this.pendingRetry = null
    this.updater.automaticIdleRestart?.cancel({ clearHeldStatus: false })
    if (this.activeDownload) {
      this.activeDownload.token?.cancel()
      this.clearActiveDownload(this.activeDownload)
    }
    this.updater.available.endDownload()
  }

  dispose(): void {
    this.invalidateActiveAttempt()
    this.checkingLinuxInstallabilityGeneration = null
    this.failedAutomaticAttempt = null
    this.metered.clear()
    this.offeredChangelog = null
  }

  downloadOfferAutomatically(options?: { recheckMetered?: boolean }): void {
    const { check, status } = this.updater
    if (options?.recheckMetered) {
      this.metered.allowRecheck()
    }
    if (
      !check.launchPending &&
      status.current.state === 'available' &&
      !status.current.externallyManaged &&
      this.canDownloadAutomatically(status.current.version)
    ) {
      this.download(true)
    }
  }

  /** Surfaces an offer that stayed suppressed while automatic download retries remained. */
  revealSuppressedOffer(): void {
    const { available, status } = this.updater
    this.metered.cancelProbe()
    if (status.current.state !== 'available' || !status.current.automaticDownload) {
      return
    }
    const { automaticDownload: _, ...manualOffer } = status.current
    available.clearAutomaticDownload()
    status.send(manualOffer)
  }

  private acceptDownloadingUpdate(
    download: Extract<UpdateStatus, { state: 'downloading' }>,
    transferred?: number
  ): boolean {
    const attempt = this.activeDownload
    const action = evaluateDownloadingProgress(
      attempt,
      download,
      this.updater.macStaging.version !== null,
      transferred
    )
    if (action === 'reject') {
      return false
    }
    if (action === 'clear-timer' && attempt) {
      this.clearStallTimer(attempt)
    } else if (action === 'arm-timer' && attempt) {
      this.armStallTimer(attempt)
    }
    return true
  }

  private hasExhaustedAutomaticDownloads(version: string): boolean {
    const prev = this.failedAutomaticAttempt
    return prev?.version === version && prev.count >= MAX_AUTO_DOWNLOAD_ATTEMPTS
  }

  private canDownloadAutomatically(version: string): boolean {
    const { settings, feed, available, quitTimeInstall } = this.updater
    return (
      app.isPackaged &&
      settings.isAutomaticDownloadAndInstallEnabled() &&
      quitTimeInstall.isSupported &&
      available.isAutomaticOffer(version) &&
      !this.hasExhaustedAutomaticDownloads(version) &&
      !this.metered.isDeferred(version) &&
      feed.isRoutine
    )
  }

  private isAttemptActive(attempt: ActiveDownload): boolean {
    return this.activeDownload === attempt && this.nextAttemptId === attempt.id
  }

  private clearStallTimer(attempt: ActiveDownload): void {
    clearTimeout(attempt.stallTimer ?? undefined)
    attempt.stallTimer = null
  }

  private clearActiveDownload(attempt: ActiveDownload): void {
    this.clearStallTimer(attempt)
    this.pendingRetry = this.pendingRetry === attempt ? null : this.pendingRetry
    this.updater.macStaging.finish()
    attempt.token?.dispose()
    this.activeDownload = this.activeDownload === attempt ? null : this.activeDownload
  }

  private armStallTimer(attempt: ActiveDownload): void {
    this.clearStallTimer(attempt)
    attempt.stallTimer = setTimeout(() => {
      if (this.isAttemptActive(attempt)) {
        attempt.token?.cancel()
        this.settleAttemptFailure(attempt, 'download_stalled')
      }
    }, AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    attempt.stallTimer.unref?.()
  }

  private settleDownloadError(attempt: ActiveDownload, err: unknown): void {
    const { message, reason } = classifyDownloadError(err)
    this.settleAttemptFailure(attempt, reason, message, err)
  }

  private settleAttemptFailure(
    attempt: ActiveDownload,
    reason: 'download_stalled' | 'download_error' | 'signature_check_blocked',
    message?: string,
    sourceError?: unknown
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
      const prev = this.failedAutomaticAttempt
      const count = (prev?.version === attempt.version ? prev.count : 0) + 1
      this.failedAutomaticAttempt = { version: attempt.version, count }
      recordDownloadOutcome(true, false, 'failed', reason)
      // Keep the offer suppressed only while another automatic download attempt remains eligible.
      available.clearAutomaticDownload()
      available.endDownload()
      const changelog =
        this.offeredChangelog?.version === attempt.version ? this.offeredChangelog.changelog : null
      const extra = this.canDownloadAutomatically(attempt.version)
        ? { automaticDownload: true }
        : {}
      status.send({ state: 'available', version: attempt.version, changelog, ...extra })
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
    recordDownloadOutcome(false, attempt.required, 'failed', reason)
    status.sendError(resolvedMessage, undefined, sourceError)
    if (attempt.pinnedBuild) {
      feed.restoreRelease()
    }
    if (teamRules.requires(attempt.version)) {
      schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
  }

  private isDownloadBusy(automatic: boolean): boolean {
    const { feed, available, macStaging, handoff } = this.updater
    return (
      feed.isSelectingBuild ||
      handoff.isAdmitted ||
      macStaging.version !== null ||
      available.isDownloadInFlight ||
      (automatic && this.activeNativeDownload !== null)
    )
  }

  private getDownloadableVersion(): string | null {
    const { available, status } = this.updater
    const cur = status.current
    if (cur.state === 'available') {
      return cur.version
    }
    return cur.state === 'error' && available.isInstallable() ? available.version : null
  }

  download(automatic = false): void {
    const { available, check, feed, status, teamRules } = this.updater
    if (
      this.isDownloadBusy(automatic) ||
      this.checkingLinuxInstallabilityGeneration === available.offerGeneration
    ) {
      return
    }
    // Retain the available version after errors so Retry Download still works.
    const version = this.getDownloadableVersion()
    const exhausted = automatic && Boolean(version && this.hasExhaustedAutomaticDownloads(version))
    if (!version || teamRules.hold(version) || exhausted) {
      return
    }
    if (process.platform !== 'linux') {
      this.continueDownload(version, automatic)
      return
    }
    // Enforce host installability in main for older renderers and direct IPC callers.
    const { offerGeneration, isRoutineOffer: isRoutineRelease } = available
    this.checkingLinuxInstallabilityGeneration = offerGeneration
    void isExternallyManagedLinuxInstall({ version, isRoutineRelease })
      .catch(() => false)
      .then((externallyManaged) => {
        if (this.checkingLinuxInstallabilityGeneration === offerGeneration) {
          this.checkingLinuxInstallabilityGeneration = null
        }
        if (
          this.isDownloadBusy(automatic) ||
          (automatic && check.launchPending) ||
          available.offerGeneration !== offerGeneration ||
          this.getDownloadableVersion() !== version ||
          teamRules.hold(version) ||
          (automatic && !this.canDownloadAutomatically(version))
        ) {
          return
        }
        if (externallyManaged) {
          recordUpdaterLifecycle('linux_package_externally_managed_download_blocked', { version })
          recordDownloadOutcome(automatic, false, 'deferred', 'externally_managed')
          // A refused Linux pin still owns the release feed; unwind it or background checks remain disabled.
          available.clear()
          feed.restoreRelease()
          const coded = updaterCodedMessage('linuxPackageExternallyManaged')
          status.send({ state: 'error', ...coded, version, retryable: false })
          return
        }
        this.continueDownload(version, automatic)
      })
  }

  private continueDownload(version: string, automatic: boolean, skipMeteredCheck = false): void {
    const { feed, available, status, teamRules } = this.updater
    const required = teamRules.requires(version)
    if (this.updater.preparation.deferUnsupervisedServe('download', version)) {
      recordDownloadOutcome(automatic, required, 'deferred', 'serve_unsupervised')
      return
    }
    // The offered release may have been withdrawn; check again instead of asking for it once more.
    if (status.current.state === 'error' && available.needsRecheckOnRetry) {
      available.clear()
      const opts = isPerfPrereleaseTag(version) ? { includePerfPrerelease: true } : undefined
      this.updater.recheck(opts)
      return
    }
    if (automatic && !required && !skipMeteredCheck) {
      const offerGeneration = available.offerGeneration
      this.metered.gateAutomaticDownload(version, {
        isBlocked: () =>
          this.isDownloadBusy(true) ||
          this.checkingLinuxInstallabilityGeneration !== null ||
          this.updater.check.launchPending ||
          available.offerGeneration !== offerGeneration ||
          available.version !== version ||
          status.current.state !== 'available' ||
          status.current.version !== version ||
          teamRules.hold(version),
        canDownloadAutomatically: () => this.canDownloadAutomatically(version),
        isRequired: () => teamRules.requires(version),
        revealOffer: () => this.revealSuppressedOffer(),
        onDeferred: () => recordDownloadOutcome(true, false, 'deferred', 'metered_network'),
        proceed: () => this.continueDownload(version, true, true)
      })
      return
    }
    this.metered.clear()
    this.updater.macStaging.finish()
    if (this.activeDownload) {
      this.invalidateActiveAttempt()
    }
    this.nextAttemptId += 1
    const attempt = createActiveDownload({
      id: this.nextAttemptId,
      version,
      automatic,
      required,
      localBuild: feed.source === 'local',
      pinnedBuild: feed.isPinnedBuild,
      waitingForPriorTransfer: this.activeNativeDownload !== null
    })
    this.activeDownload = attempt
    available.beginDownload(version, automatic)
    beginMacUpdateDownload()
    // Acknowledge acceptance before setup delays progress events so the card responds immediately.
    const requiredFields = required ? teamRules.requiredStatusFields() : {}
    status.send({ state: 'downloading', percent: 0, version, ...requiredFields })
    this.armStallTimer(attempt)
    const runAttempt = () => this.startOrQueueAttempt(attempt)
    // Prepare before download because Squirrel stages on completion unless staging is deferred to install.
    const staging = this.updater.quitTimeInstall.isMacStagingDeferred()
      ? null
      : prepareThisProcessShipItStaging()
    void (staging ? staging.then(runAttempt) : runAttempt())
  }

  private startOrQueueAttempt(attempt: ActiveDownload): void {
    if (!this.isAttemptActive(attempt)) {
      return
    }
    if (this.activeNativeDownload !== null) {
      attempt.waitingForPriorTransfer = true
      this.pendingRetry = attempt
      return
    }
    attempt.waitingForPriorTransfer = false
    void this.launchNativeTransfer(attempt)
  }

  private drainPendingRetry(): void {
    const next = this.pendingRetry
    this.pendingRetry = null
    if (!next || !this.isAttemptActive(next)) {
      return
    }
    next.waitingForPriorTransfer = false
    this.armStallTimer(next)
    void this.launchNativeTransfer(next)
  }

  private async launchNativeTransfer(attempt: ActiveDownload): Promise<void> {
    const { feed, available, teamRules } = this.updater
    if (!this.isAttemptActive(attempt)) {
      return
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
      this.activeNativeDownload = attempt
      await (attempt.token ? updater.downloadUpdate(attempt.token) : updater.downloadUpdate())
    } catch (err) {
      if (this.isAttemptActive(attempt)) {
        this.settleDownloadError(attempt, err)
      }
    } finally {
      if (this.activeNativeDownload === attempt) {
        this.activeNativeDownload = null
        this.drainPendingRetry()
      }
    }
  }
}
