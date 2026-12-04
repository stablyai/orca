import { app } from 'electron'
import { compareVersions } from '../releases/updater-fallback'
import { fetchChangelog } from '../releases/updater-changelog'
import { updateInfoDaemonProtocolError } from '../releases/updater-daemon-protocol-hold'
import { getReleaseDownloadUrl } from '../releases/updater-release-readiness'
import { releaseSelectionPolicy } from '../releases/updater-release-policy'
import { getRetainedLinuxPackageManualInstallStatus } from '../linux-package/linux-package-downloaded-status'
import * as linuxPackageRecovery from '../linux-package/linux-package-update-recovery'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  PENDING_OFFER_REFRESH_TIMEOUT_MS,
  type PendingOfferRefresh,
  type PendingOfferSnapshot
} from './updater-state'
import {
  UpdaterPendingOfferRelease,
  type PendingOfferRefreshOutcome
} from './updater-pending-offer-release'

export type { PendingOfferRefreshOutcome }

type ProbeableOffer = Extract<UpdateStatus, { state: 'available' }>
type NativeUpdateInfo = { version: string }
/** info: native cached this update. none: native answered without one. error/timeout: no answer. */
type NativeCheckResult =
  | { kind: 'info'; info: NativeUpdateInfo }
  | { kind: 'none' }
  | { kind: 'error' }
  | { kind: 'timeout' }

/**
 * Replaces an unacted release offer with a confirmed newer one, silently.
 *
 * The refresh owns no update-check attempt, so updater event handlers ignore its native events:
 * no `checking` status unmounts the card and no failure path clears the offer. Its outcome comes
 * from the native check's own result. Other checks, downloads and paired requests wait for it,
 * because they would share electron-updater's single in-flight check and cached download target.
 */
export abstract class UpdaterPendingOfferRefresh extends UpdaterPendingOfferRelease {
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

  /** The release selection a background check would use now, without any of its side effects. */
  protected getPendingOfferSelectionPolicy(): ReturnType<typeof releaseSelectionPolicy> {
    return releaseSelectionPolicy({
      team: this.getTeamUpdatePolicy?.(),
      variant: 'default',
      version: app.getVersion(),
      includePrerelease: this.includePrereleaseActive,
      memberChannel: this.getReleaseChannelOverride?.() ?? null,
      // Only an explicit user check may bypass the delay, and the probe never consumes that bypass.
      ignoreDelay: false,
      getUpdateDelayDays: this.getUpdateDelayDays
    })
  }

  /** Changes whenever member delay, channel, team policy or update mode would change eligibility. */
  protected getPendingOfferPolicyKey(): string {
    return JSON.stringify({
      selection: this.getPendingOfferSelectionPolicy(),
      team: this.getTeamUpdatePolicy?.() ?? null,
      mode: this.getEffectiveAutomaticUpdateMode()
    })
  }

  protected snapshotPendingOffer(offeredVersion: string): PendingOfferSnapshot {
    return {
      offeredVersion,
      generation: this.pendingOfferProbeGeneration,
      policyKey: this.getPendingOfferPolicyKey(),
      team: this.getTeamUpdatePolicy?.()
    }
  }

  /** The probed offer is still on screen, still eligible, and judged under the same policy. */
  protected isPendingOfferSnapshotCurrent(snapshot: PendingOfferSnapshot): boolean {
    return (
      snapshot.generation === this.pendingOfferProbeGeneration &&
      this.isPendingOfferStillShown(snapshot.offeredVersion) &&
      this.isProbeablePendingOffer(this.currentStatus) &&
      this.areBackgroundUpdateChecksEnabled() &&
      app.isPackaged &&
      snapshot.policyKey === this.getPendingOfferPolicyKey()
    )
  }

  private isPendingOfferStillShown(offeredVersion: string): boolean {
    return this.currentStatus.state === 'available' && this.currentStatus.version === offeredVersion
  }

  /** `tag` must already be a ready release strictly newer than the snapshot's offer. */
  protected async refreshPendingOffer(
    snapshot: PendingOfferSnapshot,
    tag: string
  ): Promise<PendingOfferRefreshOutcome> {
    if (!this.isPendingOfferSnapshotCurrent(snapshot)) {
      return 'kept'
    }
    const refresh: PendingOfferRefresh = {
      ...snapshot,
      priorFeedUrl: this.releaseFeedUrl,
      priorApproval: this.teamUpdateApproval,
      downloadQueued: false,
      queuedMenuCheck: null,
      automaticDownloadRequested: false,
      nativeCheck: null,
      nativeTimedOut: false
    }
    this.pendingOfferRefresh = refresh
    let outcome: PendingOfferRefreshOutcome = 'failed'
    try {
      // Only the probed tag is pinned, so no fallback feed can resolve at or below the offer.
      this.exactReleaseTargetCheck = false
      this.pinTeamApprovedReleaseFeed(getReleaseDownloadUrl(tag), snapshot.team, [tag])
      outcome = await this.settlePendingOfferRefresh(refresh, await this.checkNativeFeed(refresh))
    } catch (error) {
      console.warn('[updater] pending offer refresh failed', error)
      outcome = this.rollBackPendingOfferRefresh(refresh)
    } finally {
      this.releaseWhenNativeCheckSettles(refresh, outcome)
    }
    return outcome
  }

  private async settlePendingOfferRefresh(
    refresh: PendingOfferRefresh,
    result: NativeCheckResult
  ): Promise<PendingOfferRefreshOutcome> {
    if (result.kind === 'timeout') {
      // The hung check may still cache its update later; the card's download target is unknowable.
      this.restorePendingOfferFeed(refresh)
      return this.dropPendingOffer(refresh)
    }
    if (result.kind === 'error') {
      // A check that never answered cannot have replaced native's cached download target.
      this.restorePendingOfferFeed(refresh)
      return 'failed'
    }
    if (result.kind === 'info' && this.isStrictlyNewerOffer(result.info, refresh.offeredVersion)) {
      const changelog = await fetchChangelog(result.info.version, app.getVersion()).catch(
        () => null
      )
      if (this.isPendingOfferSnapshotCurrent(refresh)) {
        this.publishRefreshedOffer(result.info.version, changelog)
        return 'replaced'
      }
    }
    // No-update, a refused update, or an offer invalidated mid-refresh: native's cache no longer
    // provably holds the card's release, so re-check the offer's own feed before keeping it.
    this.restorePendingOfferFeed(refresh)
    return this.reconfirmPendingOffer(refresh)
  }

  /** Any throw while pinning or settling still restores the offer's feed and approval. */
  private rollBackPendingOfferRefresh(refresh: PendingOfferRefresh): PendingOfferRefreshOutcome {
    try {
      this.restorePendingOfferFeed(refresh)
      return 'failed'
    } catch (error) {
      console.warn('[updater] pending offer feed restore failed', error)
      return this.dropPendingOffer(refresh)
    }
  }

  /** Bounds the wait, while `refresh.nativeCheck` tracks the native check until it settles. */
  private async checkNativeFeed(refresh: PendingOfferRefresh): Promise<NativeCheckResult> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<NativeCheckResult>((resolve) => {
      timer = setTimeout(() => resolve({ kind: 'timeout' }), PENDING_OFFER_REFRESH_TIMEOUT_MS)
    })
    const check = this.runNativeCheck()
    // Registered before the race, so a check that answers in time clears its fence first.
    const settled: Promise<void> = check.then(() => {
      if (refresh.nativeCheck === settled) {
        refresh.nativeCheck = null
      }
    })
    refresh.nativeCheck = settled
    try {
      return await Promise.race([check, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  private runNativeCheck(): Promise<NativeCheckResult> {
    return (async (): Promise<NativeCheckResult> => {
      try {
        const result = await this.getAutoUpdater().checkForUpdates()
        return result?.isUpdateAvailable
          ? { kind: 'info', info: result.updateInfo }
          : result
            ? { kind: 'none' }
            : { kind: 'error' }
      } catch {
        return { kind: 'error' }
      }
    })()
  }

  private isStrictlyNewerOffer(info: NativeUpdateInfo, offeredVersion: string): boolean {
    return (
      compareVersions(info.version, offeredVersion) > 0 &&
      updateInfoDaemonProtocolError(info) === null
    )
  }

  private async reconfirmPendingOffer(
    refresh: PendingOfferRefresh
  ): Promise<PendingOfferRefreshOutcome> {
    if (!this.isPendingOfferStillShown(refresh.offeredVersion)) {
      return 'kept'
    }
    const result = refresh.priorFeedUrl ? await this.checkNativeFeed(refresh) : null
    if (
      result?.kind === 'info' &&
      result.info.version === refresh.offeredVersion &&
      updateInfoDaemonProtocolError(result.info) === null
    ) {
      return 'kept'
    }
    return this.dropPendingOffer(refresh)
  }

  /** Update would download something other than the card's release; let a normal check re-offer. */
  private dropPendingOffer(refresh: PendingOfferRefresh): PendingOfferRefreshOutcome {
    if (!this.isPendingOfferStillShown(refresh.offeredVersion)) {
      return 'kept'
    }
    this.clearAvailableUpdateContext()
    this.sendStatus({ state: 'idle' })
    this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
    return 'dropped'
  }

  /** Mirrors the update-available handler's routine-release publication. */
  private publishRefreshedOffer(
    version: string,
    changelog: Awaited<ReturnType<typeof fetchChangelog>> | null
  ): void {
    linuxPackageRecovery.clearTrackedLinuxPackageArtifactForOtherVersion(version)
    this.availableVersion = version
    this.availableReleaseUrl = null
    this.recordCompletedUpdateCheck()
    this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_CHECK_INTERVAL_MS)
    // Release ownership first: publishing may start an automatic download of the new offer.
    this.pendingOfferRefresh = null
    this.publishUpdateOffer(
      getRetainedLinuxPackageManualInstallStatus() ?? {
        state: 'available',
        version,
        // Externally managed installs are never probed, so the replacement is self-updating too.
        changelog
      },
      { eligible: true, backgroundCheck: true }
    )
  }

  protected abstract publishUpdateOffer(
    status: UpdateStatus,
    options: { eligible: boolean; backgroundCheck: boolean }
  ): void
}
