import { app } from 'electron'
import { compareVersions } from '../releases/updater-fallback'
import { fetchChangelog } from '../releases/updater-changelog'
import { updateInfoDaemonProtocolError } from '../releases/updater-daemon-protocol-hold'
import { getReleaseDownloadUrl } from '../releases/updater-release-readiness'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import { getRetainedLinuxPackageManualInstallStatus } from '../linux-package/linux-package-downloaded-status'
import * as linuxPackageRecovery from '../linux-package/linux-package-update-recovery'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  type PendingOfferRefresh
} from './updater-state'
import { UpdaterScheduling } from './updater-scheduling'

export type PendingOfferRefreshOutcome = 'replaced' | 'kept' | 'failed'

type NativeUpdateInfo = { version: string }

/**
 * Replaces an unacted release offer with a confirmed newer one, silently.
 *
 * The refresh owns no update-check attempt, so updater event handlers ignore its native events:
 * no `checking` status unmounts the card and no failure path clears the offer. Its outcome comes
 * from the native check's own result. Other checks and downloads wait for it (they would share
 * electron-updater's single in-flight check and its cached download target).
 */
export abstract class UpdaterPendingOfferRefresh extends UpdaterScheduling {
  protected isPendingOfferStillShown(offeredVersion: string): boolean {
    return this.currentStatus.state === 'available' && this.currentStatus.version === offeredVersion
  }

  /** `tag` must already be a ready release strictly newer than `offeredVersion`. */
  protected async refreshPendingOffer(
    offeredVersion: string,
    tag: string
  ): Promise<PendingOfferRefreshOutcome> {
    const refresh: PendingOfferRefresh = {
      offeredVersion,
      priorFeedUrl: this.releaseFeedUrl,
      priorApproval: this.teamUpdateApproval,
      downloadQueued: false,
      queuedMenuCheck: null
    }
    this.pendingOfferRefresh = refresh
    let outcome: PendingOfferRefreshOutcome = 'failed'
    try {
      // Only the probed tag is pinned, so no fallback feed can resolve at or below the offer.
      this.pinTeamApprovedReleaseFeed(getReleaseDownloadUrl(tag), this.getTeamUpdatePolicy?.(), [
        tag
      ])
      const confirmed = await this.checkNativeFeed()
      if (confirmed === undefined) {
        this.restorePendingOfferFeed(refresh)
      } else if (confirmed && this.isStrictlyNewerOffer(confirmed, offeredVersion)) {
        outcome = (await this.publishRefreshedOffer(offeredVersion, confirmed.version))
          ? 'replaced'
          : 'kept'
      } else {
        outcome = 'kept'
        this.restorePendingOfferFeed(refresh)
        if (confirmed) {
          // Native cached a release the card must not offer; re-cache the offer's own release.
          await this.reconfirmPendingOffer(refresh)
        }
      }
    } finally {
      this.pendingOfferRefresh = null
      this.runActionsQueuedDuringRefresh(refresh)
    }
    return outcome
  }

  /** undefined: the check failed; null: native reports no update; otherwise the cached update. */
  private async checkNativeFeed(): Promise<NativeUpdateInfo | null | undefined> {
    try {
      const result = await this.getAutoUpdater().checkForUpdates()
      return result?.isUpdateAvailable ? result.updateInfo : null
    } catch {
      return undefined
    }
  }

  private isStrictlyNewerOffer(info: NativeUpdateInfo, offeredVersion: string): boolean {
    return (
      compareVersions(info.version, offeredVersion) > 0 &&
      updateInfoDaemonProtocolError(info) === null
    )
  }

  private restorePendingOfferFeed(refresh: PendingOfferRefresh): void {
    this.teamUpdateApproval = refresh.priorApproval
    this.releaseFeedUrl = refresh.priorFeedUrl
    if (refresh.priorFeedUrl) {
      this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(refresh.priorFeedUrl))
    }
  }

  private async reconfirmPendingOffer(refresh: PendingOfferRefresh): Promise<void> {
    const reconfirmed = refresh.priorFeedUrl ? await this.checkNativeFeed() : undefined
    if (reconfirmed?.version === refresh.offeredVersion) {
      return
    }
    if (!this.isPendingOfferStillShown(refresh.offeredVersion)) {
      return
    }
    // Update would download something other than the card's release; let a normal check re-offer.
    this.clearAvailableUpdateContext()
    this.sendStatus({ state: 'idle' })
    this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
  }

  /** Mirrors the update-available handler's routine-release publication. */
  private async publishRefreshedOffer(offeredVersion: string, version: string): Promise<boolean> {
    linuxPackageRecovery.clearTrackedLinuxPackageArtifactForOtherVersion(version)
    const changelog = await fetchChangelog(version, app.getVersion()).catch(() => null)
    if (!this.isPendingOfferStillShown(offeredVersion)) {
      return false
    }
    this.availableVersion = version
    this.availableReleaseUrl = null
    this.recordCompletedUpdateCheck()
    this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    this.publishUpdateOffer(
      getRetainedLinuxPackageManualInstallStatus() ?? {
        state: 'available',
        version,
        // Externally managed installs are never probed, so the replacement is self-updating too.
        changelog
      },
      { eligible: true, backgroundCheck: true }
    )
    return true
  }

  private runActionsQueuedDuringRefresh(refresh: PendingOfferRefresh): void {
    if (refresh.downloadQueued) {
      this.downloadUpdate()
      return
    }
    const menuCheck = refresh.queuedMenuCheck
    if (menuCheck) {
      // Match launchPendingUserInitiatedCheckAfterInFlight: start after electron-updater's promise clears.
      setTimeout(() => this.checkForUpdatesFromMenu(menuCheck.options), 0)
    }
  }

  protected abstract publishUpdateOffer(
    status: UpdateStatus,
    options: { eligible: boolean; backgroundCheck: boolean }
  ): void
  protected abstract downloadUpdate(automatic?: boolean): void
}
