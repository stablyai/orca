import { app } from 'electron'
import { isMacInstallRequested } from '../mac-install/updater-mac-install'
import { compareVersions } from '../releases/updater-fallback'
import {
  fetchNewerReleaseTagsWithReadiness,
  normalizeTagToVersion
} from '../releases/updater-prerelease-feed'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import { PENDING_OFFER_PROBE_INTERVAL_MS, PENDING_OFFER_PROBE_RETRY_MS } from './updater-state'
import { UpdaterPendingOfferRefresh } from './updater-pending-offer-refresh'

/**
 * Keeps an unacted release offer current. A daily check can leave a superseded version on the
 * card, and Update downloads exactly what that check found. The probe reads only the release
 * feed, so a failure or an unchanged feed leaves the card, its context and the daily timer alone;
 * a silent refresh runs only once a ready release strictly newer than the offer exists.
 */
export abstract class UpdaterPendingOfferProbe extends UpdaterPendingOfferRefresh {
  /** Called on every status change: track a new probeable offer, or stop once the offer is gone. */
  protected syncPendingOfferProbe(): void {
    const status = this.currentStatus
    if (!this.isProbeablePendingOffer(status) || !this.areBackgroundUpdateChecksEnabled()) {
      this.disarmPendingOfferProbe()
      return
    }
    if (this.pendingOfferProbeVersion === status.version) {
      return
    }
    // A new offer comes from a check that just ran, so the first probe waits a full interval.
    this.disarmPendingOfferProbe()
    this.pendingOfferProbeVersion = status.version
    this.armPendingOfferProbe(PENDING_OFFER_PROBE_INTERVAL_MS)
  }

  protected disarmPendingOfferProbe(): void {
    if (this.pendingOfferProbeTimer) {
      clearTimeout(this.pendingOfferProbeTimer)
      this.pendingOfferProbeTimer = null
    }
    this.pendingOfferProbeVersion = null
    this.nextPendingOfferProbeAt = null
    this.pendingOfferProbeFailures = 0
    this.pendingOfferProbeGeneration += 1
  }

  /** Focus/resume entry point: probe only when the tracked offer is due. */
  protected probePendingOfferIfDue(): void {
    if (this.nextPendingOfferProbeAt === null || Date.now() < this.nextPendingOfferProbeAt) {
      return
    }
    void this.runPendingOfferProbe()
  }

  private armPendingOfferProbe(delayMs: number): void {
    if (this.pendingOfferProbeTimer) {
      clearTimeout(this.pendingOfferProbeTimer)
    }
    this.nextPendingOfferProbeAt = Date.now() + delayMs
    this.pendingOfferProbeTimer = setTimeout(() => {
      this.pendingOfferProbeTimer = null
      void this.runPendingOfferProbe()
    }, delayMs)
  }

  private isUpdaterBusyForPendingOfferProbe(): boolean {
    return (
      this.activeUpdateCheckAttemptId !== null ||
      this.pendingOfferRefresh !== null ||
      this.backgroundCheckLaunchPending ||
      this.localBuildSelectionInProgress ||
      this.pinnedBuildSelectionInProgress ||
      this.macInstallerStagingVersion !== null ||
      this.downloadInFlight ||
      this.pendingQuitAndInstallTimer !== null ||
      this.quitAndInstallInProgress ||
      isMacInstallRequested()
    )
  }

  protected async runPendingOfferProbe(): Promise<void> {
    const offer = this.currentStatus
    if (
      this.pendingOfferProbeInFlight ||
      // The refresh this probe launched re-arms the probe when it settles.
      this.pendingOfferRefresh !== null ||
      !this.isProbeablePendingOffer(offer) ||
      offer.version !== this.pendingOfferProbeVersion ||
      !this.areBackgroundUpdateChecksEnabled() ||
      !app.isPackaged
    ) {
      return
    }
    if (this.isUpdaterBusyForPendingOfferProbe()) {
      this.armPendingOfferProbe(PENDING_OFFER_PROBE_RETRY_MS)
      return
    }
    // One policy snapshot judges the probe and its refresh; any change invalidates both.
    const snapshot = this.snapshotPendingOffer(offer.version)
    this.pendingOfferProbeInFlight = true
    let newerReadyTag: string | null | undefined
    try {
      newerReadyTag = await this.findNewerReadyReleaseTag(offer.version)
    } catch {
      newerReadyTag = undefined
    } finally {
      this.pendingOfferProbeInFlight = false
    }
    // A check, download or dismissal during the probe owns the status now.
    if (snapshot.generation !== this.pendingOfferProbeGeneration) {
      return
    }
    if (!this.isPendingOfferSnapshotCurrent(snapshot)) {
      // Settings or policy changed mid-probe; judge the offer again under the new policy.
      this.armPendingOfferProbe(PENDING_OFFER_PROBE_RETRY_MS)
      return
    }
    if (newerReadyTag === undefined) {
      this.backOffPendingOfferProbe()
      return
    }
    if (newerReadyTag === null) {
      this.pendingOfferProbeFailures = 0
      this.armPendingOfferProbe(PENDING_OFFER_PROBE_INTERVAL_MS)
      return
    }
    if (this.isUpdaterBusyForPendingOfferProbe()) {
      this.armPendingOfferProbe(PENDING_OFFER_PROBE_RETRY_MS)
      return
    }
    console.info(
      `[updater] pending offer ${offer.version} superseded by ${newerReadyTag}; refreshing offer`
    )
    // Armed before launch so a refresh that settles without a status change still probes later.
    this.armPendingOfferProbe(PENDING_OFFER_PROBE_INTERVAL_MS)
    const outcome = await this.refreshPendingOffer(snapshot, newerReadyTag)
    if (snapshot.generation !== this.pendingOfferProbeGeneration) {
      // A replaced or withdrawn offer re-armed (or disarmed) through its own status change.
      return
    }
    if (outcome === 'failed') {
      this.backOffPendingOfferProbe()
    } else {
      this.pendingOfferProbeFailures = 0
    }
  }

  private backOffPendingOfferProbe(): void {
    // Offline wake must not wait a full interval once the network returns.
    const backoffMs = PENDING_OFFER_PROBE_RETRY_MS * 2 ** this.pendingOfferProbeFailures
    this.pendingOfferProbeFailures += 1
    this.armPendingOfferProbe(Math.min(backoffMs, PENDING_OFFER_PROBE_INTERVAL_MS))
  }

  /**
   * Mirrors a background check's release selection (channel, delay, team minimum) without its
   * side effects: no feed pin, no delayed-update or delay-bypass state changes. Delay, minimum and
   * daemon-protocol decisions use the running version exactly as a real check does; readiness is
   * probed only for releases strictly newer than the offer, since nothing else can replace it.
   * Returns null when nothing newer is ready, and throws when the feed cannot answer.
   */
  private async findNewerReadyReleaseTag(offeredVersion: string): Promise<string | null> {
    const currentVersion = app.getVersion()
    const { isPerfCheck, includePrerelease, delayDays, minimumVersion } =
      this.getPendingOfferSelectionPolicy()
    const result = await fetchNewerReleaseTagsWithReadiness(currentVersion, 1, {
      includePrerelease,
      ...(isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
      ...(minimumVersion ? { minimumVersion } : {}),
      ...(delayDays > 0 ? { minReleaseAgeMs: updateDelayDaysToMs(delayDays) } : {}),
      minExclusiveVersion: offeredVersion
    })
    if (result.state === 'unavailable' || (delayDays > 0 && !result.releaseDelay)) {
      throw new Error('Release feed unavailable')
    }
    // A full check pins the verified last-good tag while the newest release publishes.
    const readyTag =
      result.state === 'ready'
        ? result.tags[0]
        : result.state === 'not-ready'
          ? result.lastGoodTag
          : undefined
    if (!readyTag || compareVersions(normalizeTagToVersion(readyTag), offeredVersion) <= 0) {
      return null
    }
    return readyTag
  }
}
