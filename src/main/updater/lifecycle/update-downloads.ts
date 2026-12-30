import { app } from 'electron'
import type { CancellationToken } from 'electron-updater'
import { errorMessage } from '../../../shared/errors/error-message'
import type { UpdateCheckOptions, UpdateStatus } from '../../../shared/updater/update-status-types'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { UpdateCheckSchedule } from '../checks/update-check-schedule'
import { createDownloadToken } from '../electron-updater-loader'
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
import type { TeamUpdateRules } from './team-update-rules'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'
import { AUTO_UPDATE_RETRY_INTERVAL_MS } from './updater-state'

/** Offers a found update, downloads it, and passes a finished download on to be installed. */
export class UpdateDownloads {
  private downloadId = 0
  private token: CancellationToken | null = null
  private queuedDownload: { offer: UpdateStatus; automatic: boolean } | null = null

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
      recheck: (options?: UpdateCheckOptions) => void
    }
  ) {}

  get isCancelled(): boolean {
    return this.token?.cancelled ?? false
  }

  cancel(downloadId: number): boolean {
    const { status, teamRules, available } = this.updater
    const current = status.current
    if (
      current.state !== 'downloading' ||
      current.downloadId !== downloadId ||
      !this.token ||
      this.token.cancelled ||
      teamRules.requires(current.version)
    ) {
      return false
    }
    available.clearAutomaticDownload()
    this.token.cancel()
    return true
  }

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
      this.download()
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
    if (download.state === 'downloading') {
      if (this.isCancelled) {
        return
      }
      if (teamRules.requires(download.version)) {
        status.send({ ...download, ...teamRules.requiredStatusFields() })
      } else if (this.token && download.percent < 100) {
        status.send({ ...download, downloadId: this.downloadId })
      } else {
        status.send(download)
      }
      return
    }
    if (download.state === 'downloaded') {
      macStaging.finish()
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
    // A policy change can replace the offer before electron-updater releases its shared promise.
    if (this.token) {
      this.queuedDownload = { offer: status.current, automatic }
      return
    }
    const version =
      status.current.state === 'available' ? status.current.version : available.version
    if (!version || teamRules.hold(version)) {
      return
    }
    // Enforce host installability in main for older renderers and direct IPC callers.
    if (isExternallyManagedLinuxInstall()) {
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
      return
    }
    // The offered release may have been withdrawn; check again instead of asking for it once more.
    if (status.current.state === 'error' && available.needsRecheckOnRetry) {
      available.clear()
      this.updater.recheck(
        isPerfPrereleaseTag(version) ? { includePerfPrerelease: true } : undefined
      )
      return
    }
    macStaging.finish()
    available.beginDownload(version, automatic)
    quitTimeInstall.beginDownload()
    const localBuildDownload = feed.source === 'local'
    beginMacUpdateDownload()
    const changelog = status.current.state === 'available' ? status.current.changelog : null
    const token = createDownloadToken()
    this.token = token
    this.downloadId++
    this.publishProgress({ state: 'downloading', percent: 0, version })
    const startDownload = async (): Promise<void> => {
      try {
        if (teamRules.hold(version) || token.cancelled) {
          return
        }
        prepareElectronUpdaterProxySession()
        await feed.autoUpdater().downloadUpdate(token)
      } catch (err) {
        if (token.cancelled) {
          return
        }
        const message = errorMessage(err)
        if (localBuildDownload) {
          status.sendLocalBuildError(message)
        } else {
          status.sendError(message, undefined, err)
          if (teamRules.requires(version)) {
            schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
          }
        }
      } finally {
        this.token = null
        const queued = this.queuedDownload
        this.queuedDownload = null
        if (queued?.offer === status.current) {
          if (queued.automatic) {
            this.downloadOfferAutomatically()
          } else {
            this.download()
          }
        } else if (
          token.cancelled &&
          status.current.state === 'downloading' &&
          macStaging.version === null
        ) {
          // Recheck team policy without restarting an optional automatic download.
          this.publishOffer(
            {
              state: 'available',
              version,
              changelog,
              releaseUrl: available.releaseUrl ?? undefined
            },
            { eligible: false, backgroundCheck: false }
          )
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
