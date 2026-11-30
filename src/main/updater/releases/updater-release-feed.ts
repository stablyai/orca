import { app } from 'electron'
import {
  fetchLatestStableReleaseTag,
  fetchNewerReleaseTagsWithReadiness
} from './updater-prerelease-feed'
import { getReleaseDownloadUrl } from './updater-release-readiness'
import { toDelayedUpdate } from './updater-release-delay'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import { isMissingUpdateManifestFailure } from './updater-fallback'
import { releaseSelectionPolicy } from './updater-release-policy'
import { ReleaseFeedPreflightError, type CheckFailureSource } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { UpdaterInstallExecution } from '../lifecycle/updater-install-execution'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

export abstract class UpdaterReleaseFeed extends UpdaterInstallExecution {
  protected clearPrereleaseFallbackContextIfSettled(): void {
    if (
      this.pendingPrereleaseFallback?.fallbackResultHandled &&
      !this.pendingPrereleaseFallback.suppressedPrimaryPromiseFailureKey &&
      !this.pendingPrereleaseFallback.suppressedPrimaryEventFailure &&
      !this.pendingPrereleaseFallback.suppressedFallbackPromiseFailureKey &&
      !this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey
    ) {
      this.clearPrereleaseFallbackContext()
    }
  }

  protected getMissingManifestPrereleaseFallbackUserInitiated(): boolean | null {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return null
    }
    return this.pendingPrereleaseFallback.userInitiated
  }

  protected markMissingManifestPrereleaseFallbackChecking(): void {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return
    }
    this.pendingPrereleaseFallback.fallbackCheckingForUpdateSeen = true
  }

  protected consumeMissingManifestPrereleaseFallbackResult(): { userInitiated: boolean } | null {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return null
    }
    const result = { userInitiated: this.pendingPrereleaseFallback.userInitiated }
    this.pendingPrereleaseFallback.fallbackResultHandled = true
    this.clearPrereleaseFallbackContextIfSettled()
    return result
  }

  protected suppressMissingManifestPrereleaseFallbackPromiseFailure(message: string): void {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return
    }
    this.pendingPrereleaseFallback.suppressedFallbackPromiseFailureKey = this.getCheckFailureKey(
      message,
      this.pendingPrereleaseFallback.userInitiated
    )
  }

  protected shouldSuppressMissingManifestPrereleaseFallbackEvent(
    message: string,
    error: unknown
  ): boolean {
    if (!this.pendingPrereleaseFallback?.retryLaunched) {
      return false
    }
    const failureKey = this.getCheckFailureKey(
      message,
      this.pendingPrereleaseFallback.userInitiated
    )
    const primaryEventSuppression = this.pendingPrereleaseFallback.suppressedPrimaryEventFailure
    if (primaryEventSuppression?.failureKey === failureKey) {
      const isPrimaryPromisePair = primaryEventSuppression.error === error
      // After fallback starts, identical messages may be its own errors; message matching alone is unsafe.
      if (isPrimaryPromisePair || !this.pendingPrereleaseFallback.fallbackCheckingForUpdateSeen) {
        this.pendingPrereleaseFallback.suppressedPrimaryEventFailure = null
        this.clearPrereleaseFallbackContextIfSettled()
        return true
      }
    }
    if (this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey === failureKey) {
      this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey = null
      this.clearPrereleaseFallbackContextIfSettled()
      return true
    }
    return false
  }

  protected markMissingManifestPrereleaseFallbackPromiseHandled(message: string): void {
    if (
      !this.pendingPrereleaseFallback?.retryLaunched ||
      this.pendingPrereleaseFallback.fallbackResultHandled
    ) {
      return
    }
    this.pendingPrereleaseFallback.suppressedFallbackEventFailureKey = this.getCheckFailureKey(
      message,
      this.pendingPrereleaseFallback.userInitiated
    )
  }

  protected async pinDefaultReleaseFeed(
    variant: UpdateCheckVariant = 'default'
  ): Promise<'ready' | 'not-available'> {
    const attemptId = this.activeUpdateCheckAttemptId
    // Pin the concrete tag because latest/download can move between check and download; stable checks exclude prereleases.
    const currentVersion = app.getVersion()
    const team = this.getTeamUpdatePolicy?.()
    const { isPerfCheck, includePrerelease, delayDays, minimumVersion } = releaseSelectionPolicy({
      team,
      variant,
      version: currentVersion,
      includePrerelease: this.includePrereleaseActive,
      memberChannel: this.getReleaseChannelOverride?.() ?? null,
      ignoreDelay: this.ignoreUpdateDelayOnce,
      getUpdateDelayDays: this.getUpdateDelayDays
    })
    this.configureTeamReleaseChannel(team, includePrerelease)
    this.ignoreUpdateDelayOnce = false
    const now = Date.now()
    const releaseTagsResult = await fetchNewerReleaseTagsWithReadiness(
      currentVersion,
      includePrerelease ? 2 : 1,
      {
        includePrerelease,
        ...(isPerfCheck ? { releaseFilter: 'perf' as const } : {}),
        ...(minimumVersion ? { minimumVersion } : {}),
        ...(delayDays > 0 ? { minReleaseAgeMs: updateDelayDaysToMs(delayDays), now } : {})
      }
    )
    // Timed-out preflight must never replace a newer attempt's feed.
    if (attemptId === null || !this.isActiveUpdateCheckAttempt(attemptId)) {
      return 'not-available'
    }
    const releaseDelay = releaseTagsResult.releaseDelay
    this.delayedUpdate = toDelayedUpdate(releaseDelay?.heldRelease, delayDays)
    if (delayDays > 0 && !releaseDelay) {
      throw new ReleaseFeedPreflightError('manifest-unavailable', variant, 'Unknown release age')
    }
    const newerTag = releaseTagsResult.tags[0] ?? null
    const fallbackTag = includePrerelease ? (releaseTagsResult.tags[1] ?? null) : null
    this.pendingPrereleaseFallback =
      includePrerelease && newerTag && fallbackTag
        ? {
            primaryTag: newerTag,
            fallbackTag,
            userInitiated: false,
            suppressedPrimaryPromiseFailureKey: null,
            suppressedPrimaryEventFailure: null,
            suppressedFallbackPromiseFailureKey: null,
            suppressedFallbackEventFailureKey: null,
            fallbackResultHandled: false,
            fallbackCheckingForUpdateSeen: false,
            retryLaunched: false
          }
        : null
    if (newerTag) {
      this.clearPublishingWindowLastGoodCheck()
      const url = getReleaseDownloadUrl(newerTag)
      console.info(
        `[updater] release feed pinned: current=${currentVersion} includePrerelease=${includePrerelease} → ${url}`
      )
      this.pinTeamApprovedReleaseFeed(url, team, releaseTagsResult.tags)
      return 'ready'
    }
    if (releaseTagsResult.state === 'not-ready') {
      this.clearPrereleaseFallbackContext()
      if (releaseTagsResult.lastGoodTag) {
        // While the newest tag publishes, a verified last-good feed lets electron-updater emit a real result.
        const url = getReleaseDownloadUrl(releaseTagsResult.lastGoodTag)
        console.info(
          `[updater] release feed pinned to last-good: current=${currentVersion} includePrerelease=${includePrerelease} → ${url}`
        )
        this.publishingWindowLastGoodCheck = { lastGoodTag: releaseTagsResult.lastGoodTag }
        this.pinTeamApprovedReleaseFeed(url, team, [releaseTagsResult.lastGoodTag])
        return 'ready'
      }
      this.clearPublishingWindowLastGoodCheck()
      console.info(
        `[updater] release feed deferred: current=${currentVersion} includePrerelease=${includePrerelease}; newest release assets are not ready`
      )
      throw new ReleaseFeedPreflightError(
        'release-not-ready',
        isPerfCheck ? 'perf' : includePrerelease ? 'prerelease' : 'default',
        'Latest release artifacts are not ready'
      )
    }
    this.clearPrereleaseFallbackContext()
    this.clearPublishingWindowLastGoodCheck()
    if (releaseTagsResult.state === 'no-newer' && releaseTagsResult.daemonProtocolHeldTag) {
      // The stable fallback would pin the same older-protocol release.
      console.info(
        `[updater] release ${releaseTagsResult.daemonProtocolHeldTag} held: older daemon protocol than current=${currentVersion}`
      )
      return 'not-available'
    }
    if (
      releaseTagsResult.state === 'unavailable' &&
      releaseTagsResult.unavailableReason === 'manifest' &&
      !includePrerelease
    ) {
      throw new ReleaseFeedPreflightError(
        'manifest-unavailable',
        'default',
        'Unable to find latest version on GitHub'
      )
    }
    if (isPerfCheck || minimumVersion) {
      if (releaseTagsResult.state === 'no-newer') {
        console.info(
          `[updater] matching release not found: current=${currentVersion} includePrerelease=${includePrerelease}`
        )
        return 'not-available'
      }
      throw new Error(
        isPerfCheck
          ? 'Could not resolve perf update feed'
          : 'Could not resolve the required update feed'
      )
    }
    if (releaseDelay?.heldRelease) {
      // Everything newer is still inside the delay; the stable fallback would offer it anyway.
      console.info(
        `[updater] release ${releaseDelay.heldRelease.tag} held by ${delayDays}-day update delay`
      )
      return 'not-available'
    }
    const { tag: stableTag, daemonProtocolHeldTag } =
      await fetchLatestStableReleaseTag(currentVersion)
    if (!this.isActiveUpdateCheckAttempt(attemptId)) {
      return 'not-available'
    }
    if (daemonProtocolHeldTag) {
      console.info(
        `[updater] stable fallback ${daemonProtocolHeldTag} held: older daemon protocol than current=${currentVersion}`
      )
      return 'not-available'
    }
    if (stableTag && releaseDelay && !releaseDelay.isTagOldEnough(stableTag)) {
      console.info(`[updater] stable fallback ${stableTag} held by ${delayDays}-day update delay`)
      return 'not-available'
    }
    if (!stableTag) {
      throw new ReleaseFeedPreflightError(
        'manifest-unavailable',
        'default',
        'Unable to resolve a ready stable release on GitHub'
      )
    }
    const url = getReleaseDownloadUrl(stableTag)
    console.info(`[updater] stable fallback feed pinned: current=${currentVersion} → ${url}`)
    this.pinTeamApprovedReleaseFeed(url, team, [stableTag])
    return 'ready'
  }

  protected retryPrereleaseFallbackAfterMissingManifest(
    message: string,
    userInitiated: boolean | undefined,
    source: CheckFailureSource,
    failureKey: string,
    sourceError?: unknown
  ): boolean {
    if (
      !this.pendingPrereleaseFallback ||
      this.pendingPrereleaseFallback.retryLaunched ||
      !isMissingUpdateManifestFailure(message)
    ) {
      return false
    }
    const attemptId = this.activeUpdateCheckAttemptId
    if (attemptId === null) {
      return false
    }
    // A published tag may lack its manifest briefly; retry once on the previous feed for normal not-available handling.
    this.pendingPrereleaseFallback.retryLaunched = true
    this.pendingPrereleaseFallback.userInitiated = Boolean(userInitiated)
    this.pendingPrereleaseFallback.suppressedPrimaryPromiseFailureKey =
      source === 'event' ? failureKey : null
    this.pendingPrereleaseFallback.suppressedPrimaryEventFailure =
      source === 'promise' ? { failureKey, error: sourceError } : null
    this.pendingPrereleaseFallback.fallbackCheckingForUpdateSeen = false
    const { primaryTag, fallbackTag } = this.pendingPrereleaseFallback
    const url = getReleaseDownloadUrl(fallbackTag)
    console.info(
      `[updater] prerelease manifest missing for ${primaryTag}; retrying once against ${url}`
    )
    const autoUpdater = this.getAutoUpdater()
    autoUpdater.setFeedURL(getGenericUpdateFeedOptions(url))
    this.userInitiatedCheck = Boolean(userInitiated)
    this.backgroundCheckLaunchPending = !userInitiated
    this.armUpdateCheckStallTimer(attemptId)
    this.markUpdateCheckLaunched(attemptId)
    void autoUpdater
      .checkForUpdates()
      .then(() => this.handleSettledUpdateCheckPromise(attemptId))
      .catch((err) => {
        if (!this.isActiveUpdateCheckAttempt(attemptId)) {
          return
        }
        const fallbackMessage = String(err?.message ?? err)
        if (userInitiated) {
          this.userInitiatedCheck = false
        } else {
          this.backgroundCheckLaunchPending = false
        }
        this.markMissingManifestPrereleaseFallbackPromiseHandled(fallbackMessage)
        this.consumeMissingManifestPrereleaseFallbackResult()
        void this.sendCheckFailureStatus(fallbackMessage, userInitiated, 'fallback-promise', err)
      })
    return true
  }
}
