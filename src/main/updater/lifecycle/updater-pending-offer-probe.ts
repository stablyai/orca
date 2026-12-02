import { app } from 'electron'
import { isMacInstallRequested } from '../mac-install/updater-mac-install'
import { compareVersions } from '../releases/updater-fallback'
import {
  fetchNewerReleaseTagsWithReadiness,
  normalizeTagToVersion
} from '../releases/updater-prerelease-feed'
import { releaseSelectionPolicy } from '../releases/updater-release-policy'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { PENDING_OFFER_PROBE_INTERVAL_MS, PENDING_OFFER_PROBE_RETRY_MS } from './updater-state'
import { UpdaterPendingOfferRefresh } from './updater-pending-offer-refresh'

type ProbeableOffer = Extract<UpdateStatus, { state: 'available' }>

/**
 * Keeps an unacted release offer current. A daily check can leave a superseded version on the
 * card, and Update downloads exactly what that check found. The probe reads only the release
 * feed, so a failure or an unchanged feed leaves the card, its context and the daily timer alone;
 * a silent refresh runs only once a ready release strictly newer than the offer exists.
 */
export abstract class UpdaterPendingOfferProbe extends UpdaterPendingOfferRefresh {
  protected isProbeablePendingOffer(status: UpdateStatus): status is ProbeableOffer {
    return (
      status.state === 'available' &&
      !status.automaticDownload &&
      !status.externallyManaged &&
      !status.requiredByTeam &&
      this.activeUpdateSource === 'release' &&
      !this.isPinnedBuildActive &&
      !this.exactReleaseTargetActive
    )
  }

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
    const generation = this.pendingOfferProbeGeneration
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
    if (generation !== this.pendingOfferProbeGeneration) {
      return
    }
    if (newerReadyTag === undefined) {
      this.backOffPendingOfferProbe()
      return
    }
    this.pendingOfferProbeFailures = 0
    this.armPendingOfferProbe(PENDING_OFFER_PROBE_INTERVAL_MS)
    if (newerReadyTag === null) {
      return
    }
    if (this.isUpdaterBusyForPendingOfferProbe()) {
      this.armPendingOfferProbe(PENDING_OFFER_PROBE_RETRY_MS)
      return
    }
    console.info(
      `[updater] pending offer ${offer.version} superseded by ${newerReadyTag}; refreshing offer`
    )
    const outcome = await this.refreshPendingOffer(offer.version, newerReadyTag)
    // A replaced offer re-arms through its status change; a failed refresh keeps the offer and retries.
    if (outcome === 'failed' && generation === this.pendingOfferProbeGeneration) {
      this.backOffPendingOfferProbe()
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
    const { isPerfCheck, includePrerelease, delayDays, minimumVersion } = releaseSelectionPolicy({
      team: this.getTeamUpdatePolicy?.(),
      variant: 'default',
      version: currentVersion,
      includePrerelease: this.includePrereleaseActive,
      memberChannel: this.getReleaseChannelOverride?.() ?? null,
      // Only an explicit user check may bypass the delay, and the probe never consumes that bypass.
      ignoreDelay: false,
      getUpdateDelayDays: this.getUpdateDelayDays
    })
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
