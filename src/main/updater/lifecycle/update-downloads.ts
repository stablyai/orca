import { app } from 'electron'
import { prestageBunAotRuntimeForUpdate } from '../../runtime/bun-aot-runtime-lifecycle'
import {
  classifyUpdaterDownloadFailure,
  trackLinuxPackageDownloadedOutcome,
  trackUpdaterOutcome
} from '../../telemetry/updater-telemetry'
import type { AppUpdateOutcomeReason } from '../../../shared/telemetry/schemas/telemetry-updater-event-schemas'
import { errorMessage } from '../../../shared/errors/error-message'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { UpdateCheckSchedule } from '../checks/update-check-schedule'
import type { InstallHandoff } from '../install/install-handoff'
import type { InstallPreparation } from '../install/install-preparation'
import type { InstallRequests } from '../install/install-requests'
import type { MacStagingWatch } from '../install/mac-staging-watch'
import type { QuitTimeInstall } from '../install/quit-time-install'
import type { RequiredTeamRestart } from '../install/required-team-restart'
import {
  isExternallyManagedLinuxInstall,
  type LinuxPackageType
} from '../linux-package/linux-update-package-type'
import { prepareThisProcessShipItStaging } from '../mac-install/shipit-leftover-recovery'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'
import type { UpdateFeed } from '../releases/update-feed'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type { AvailableUpdate } from './available-update'
import { prepareElectronUpdaterProxySession } from './electron-updater-proxy-session'
import type { TeamUpdateRules } from './team-update-rules'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'
import { AUTO_UPDATE_RETRY_INTERVAL_MS } from './updater-state'

/** Offers a found update, downloads it, and passes a finished download on to be installed. */
export class UpdateDownloads {
  private activeDownload: { user?: boolean; local: boolean } | null = null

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
      this.download(false, false)
    } else if (autoDownload) {
      this.downloadOfferAutomatically()
    }
  }

  publishProgress(download: UpdateStatus): void {
    const {
      settings,
      available,
      status,
      teamRules,
      requiredRestart,
      macStaging,
      handoff,
      installs
    } = this.updater
    if (download.state === 'error') {
      trackLinuxPackageDownloadedOutcome(download, status.current, (reason, pkg) =>
        reason
          ? this.failActiveDownload(reason, undefined, undefined, pkg)
          : (this.activeDownload = null)
      )
    }
    if (download.state === 'downloading' && teamRules.requires(download.version)) {
      status.send({ ...download, ...teamRules.requiredStatusFields() })
      return
    }
    if (download.state === 'downloaded') {
      macStaging.finish()
      this.activeDownload = null
      if (teamRules.hold(download.version)) {
        return
      }
      if (teamRules.requires(download.version)) {
        requiredRestart.publishDownload(download)
        return
      }
    }
    if (download.state !== 'downloaded' || !available.isAutomaticDownload(download.version)) {
      status.send(download)
      return
    }
    if (handoff.isRequested) {
      return
    }
    const automatic = settings.isAutomaticDownloadAndInstallEnabled()
    status.send(automatic ? { ...download, installing: true } : download, { force: true })
    if (automatic) {
      installs.request('automatic')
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

  private canDownloadAutomatically(version: string): boolean {
    const { settings, feed, available, quitTimeInstall } = this.updater
    return (
      app.isPackaged &&
      settings.isAutomaticDownloadAndInstallEnabled() &&
      quitTimeInstall.isSupported &&
      available.isAutomaticOffer(version) &&
      feed.isRoutine
    )
  }

  failActiveDownload(
    reason?: AppUpdateOutcomeReason,
    error?: unknown,
    message?: string,
    packageType?: LinuxPackageType
  ): void {
    const d = this.activeDownload
    if (!d || d.local) {
      return
    }
    this.activeDownload = null
    trackUpdaterOutcome({
      outcome: 'download_failed',
      reason: reason ?? classifyUpdaterDownloadFailure(message, error),
      userInitiated: d.user,
      packageType
    })
  }

  download(automatic = false, userInitiated: boolean | undefined = !automatic): void {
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
    // Enforce host installability in main for older renderers and direct IPC callers.
    if (isExternallyManagedLinuxInstall()) {
      trackUpdaterOutcome({
        outcome: 'download_failed',
        reason: 'externally_managed',
        userInitiated
      })
      recordUpdaterLifecycle('linux_package_externally_managed_download_blocked', {
        version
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
    if (preparation.deferUnsupervisedServe('download', version)) {
      trackUpdaterOutcome({
        outcome: 'download_failed',
        reason: 'serve_not_supervised',
        userInitiated
      })
      return
    }
    macStaging.finish()
    available.beginDownload(version, automatic)
    const localBuildDownload = feed.source === 'local'
    this.activeDownload = { user: userInitiated, local: localBuildDownload }
    beginMacUpdateDownload()
    // Acknowledge acceptance before setup delays progress events so the card responds immediately.
    const required = teamRules.requires(version)
    status.send({
      state: 'downloading',
      percent: 0,
      version,
      ...(required ? teamRules.requiredStatusFields() : {})
    })
    const startDownload = async (): Promise<void> => {
      if (teamRules.hold(version)) {
        this.activeDownload = null
        available.endDownload()
        return
      }
      void prestageBunAotRuntimeForUpdate(version)
      try {
        prepareElectronUpdaterProxySession()
        await feed.autoUpdater().downloadUpdate()
      } catch (err) {
        available.endDownload()
        const message = errorMessage(err)
        if (localBuildDownload) {
          status.sendLocalBuildError(message)
        } else {
          this.failActiveDownload(undefined, err, message)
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
