import { app } from 'electron'
import { fetchNewerReleaseTagsWithReadiness } from './updater-prerelease-feed'
import { fetchLatestStableReleaseTag } from './updater-latest-stable-release'
import { holdForDaemonProtocol } from './updater-daemon-protocol-hold'
import { getReleaseDownloadUrl, resolveFirstReadyManifestTag } from './updater-release-readiness'
import { toDelayedUpdate } from './updater-release-delay'
import { updateDelayDaysToMs } from '../../../shared/updater/update-delay'
import {
  appendApprovedFallbackTag,
  armPrereleaseFallbackRetry,
  consumeSuppressedPrereleaseFallbackEvent,
  createPrereleaseFallbackContext,
  getLatestStablePreflightErrorSpec,
  getPublishingWindowCandidateTags,
  isMissingUpdateManifestFailure,
  isPrereleaseFallbackSettled,
  resolveLatePrereleaseFallback
} from './updater-fallback'
import { releaseSelectionPolicy, type TeamUpdatePolicy } from './updater-release-policy'
import { ReleaseFeedPreflightError, type CheckFailureSource } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { UpdaterInstallExecution } from '../lifecycle/updater-install-execution'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'

export abstract class UpdaterReleaseFeed extends UpdaterInstallExecution {
  protected clearPrereleaseFallbackContextIfSettled(): void {
    if (isPrereleaseFallbackSettled(this.pendingPrereleaseFallback)) {
      this.clearPrereleaseFallbackContext()
    }
  }

  private getActivePrereleaseFallback() {
    const fb = this.pendingPrereleaseFallback
    return fb?.retryLaunched && !fb.fallbackResultHandled ? fb : null
  }

  protected getMissingManifestPrereleaseFallbackUserInitiated(): boolean | null {
    return this.getActivePrereleaseFallback()?.userInitiated ?? null
  }

  protected markMissingManifestPrereleaseFallbackChecking(): void {
    const fb = this.getActivePrereleaseFallback()
    if (fb) {
      fb.fallbackCheckingForUpdateSeen = true
    }
  }

  protected consumeMissingManifestPrereleaseFallbackResult(): { userInitiated: boolean } | null {
    const fb = this.getActivePrereleaseFallback()
    if (!fb) {
      return null
    }
    fb.fallbackResultHandled = true
    this.clearPrereleaseFallbackContextIfSettled()
    return { userInitiated: fb.userInitiated }
  }

  protected suppressMissingManifestPrereleaseFallbackPromiseFailure(message: string): void {
    const fb = this.getActivePrereleaseFallback()
    if (fb) {
      fb.suppressedFallbackPromiseFailureKey = this.getCheckFailureKey(message, fb.userInitiated)
    }
  }

  protected shouldSuppressMissingManifestPrereleaseFallbackEvent(
    message: string,
    error: unknown
  ): boolean {
    const fb = this.pendingPrereleaseFallback
    if (!fb?.retryLaunched) {
      return false
    }
    const failureKey = this.getCheckFailureKey(message, fb.userInitiated)
    if (!consumeSuppressedPrereleaseFallbackEvent(fb, failureKey, error)) {
      return false
    }
    this.clearPrereleaseFallbackContextIfSettled()
    return true
  }

  protected markMissingManifestPrereleaseFallbackPromiseHandled(message: string): void {
    const fb = this.getActivePrereleaseFallback()
    if (fb) {
      fb.suppressedFallbackEventFailureKey = this.getCheckFailureKey(message, fb.userInitiated)
    }
  }

  private pinResolvedReleaseTag(
    tag: string,
    team: TeamUpdatePolicy | undefined,
    approvedTags: string[],
    logPrefix: string
  ): 'ready' {
    const url = getReleaseDownloadUrl(tag)
    console.info(`${logPrefix} → ${url}`)
    this.pinTeamApprovedReleaseFeed(url, team, approvedTags)
    return 'ready'
  }

  protected async pinDefaultReleaseFeed(
    variant: UpdateCheckVariant = 'default',
    includePublishingWindowFallback = true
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
        includePublishingWindowFallback,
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
    const fallbackCandidates = getPublishingWindowCandidateTags(releaseTagsResult)
    const isActive = () => this.isActiveUpdateCheckAttempt(attemptId)
    const resolveJoinedFallback = async (): Promise<string | null> =>
      fallbackCandidates.length > 0 && this.activeCheckContext?.localJoined
        ? resolveFirstReadyManifestTag(fallbackCandidates, currentVersion, isActive)
        : null
    let fallbackTag = includePrerelease ? (releaseTagsResult.tags[1] ?? null) : null
    if (includePrerelease && newerTag && !fallbackTag && fallbackCandidates.length > 0) {
      if (this.activeCheckContext?.localJoined) {
        fallbackTag = await resolveJoinedFallback()
        if (!isActive()) {
          return 'not-available'
        }
      } else if (this.activeCheckContext) {
        const candidateTags = fallbackCandidates
        this.activeCheckContext.prereleaseFallback = { primaryTag: newerTag, candidateTags }
      }
    }
    this.pendingPrereleaseFallback =
      includePrerelease && newerTag && fallbackTag
        ? createPrereleaseFallbackContext(newerTag, fallbackTag)
        : null
    const logCtx = `current=${currentVersion} includePrerelease=${includePrerelease}`
    if (newerTag) {
      this.clearPublishingWindowLastGoodCheck()
      return this.pinResolvedReleaseTag(
        newerTag,
        team,
        appendApprovedFallbackTag(releaseTagsResult.tags, fallbackTag),
        `[updater] release feed pinned: ${logCtx}`
      )
    }
    if (releaseTagsResult.state === 'not-ready') {
      this.clearPrereleaseFallbackContext()
      const lastGoodTag =
        releaseTagsResult.lastGoodTag ?? (await resolveJoinedFallback()) ?? undefined
      if (!isActive()) {
        return 'not-available'
      }
      if (lastGoodTag) {
        // While the newest tag publishes, a verified last-good feed lets electron-updater emit a real result.
        this.publishingWindowLastGoodCheck = { lastGoodTag }
        return this.pinResolvedReleaseTag(
          lastGoodTag,
          team,
          [lastGoodTag],
          `[updater] release feed pinned to last-good: ${logCtx}`
        )
      }
      this.clearPublishingWindowLastGoodCheck()
      console.info(
        `[updater] release feed deferred: ${logCtx}; newest release assets are not ready`
      )
      throw new ReleaseFeedPreflightError(
        'release-not-ready',
        isPerfCheck ? 'perf' : includePrerelease ? 'prerelease' : 'default',
        'Latest release artifacts are not ready',
        !includePublishingWindowFallback && !this.activeCheckContext?.localJoined
      )
    }
    this.clearPrereleaseFallbackContext()
    this.clearPublishingWindowLastGoodCheck()
    if (releaseTagsResult.state === 'no-newer' && releaseTagsResult.daemonProtocolHeldTag) {
      // The stable fallback would pin the same older-protocol release.
      return holdForDaemonProtocol(releaseTagsResult.daemonProtocolHeldTag, currentVersion)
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
        console.info(`[updater] matching release not found: ${logCtx}`)
        return 'not-available'
      }
      throw new Error(`Could not resolve ${isPerfCheck ? 'perf' : 'the required'} update feed`)
    }
    if (releaseDelay?.heldRelease) {
      // Everything newer is still inside the delay; the stable fallback would offer it anyway.
      console.info(
        `[updater] release ${releaseDelay.heldRelease.tag} held by ${delayDays}-day update delay`
      )
      return 'not-available'
    }
    const latest = await fetchLatestStableReleaseTag(currentVersion)
    if (!isActive()) {
      return 'not-available'
    }
    if (latest.daemonProtocolHeldTag) {
      return holdForDaemonProtocol(latest.daemonProtocolHeldTag, currentVersion)
    }
    if (latest.tag && releaseDelay && !releaseDelay.isTagOldEnough(latest.tag)) {
      console.info(`[updater] stable fallback ${latest.tag} held by ${delayDays}-day update delay`)
      return 'not-available'
    }
    if (!latest.tag) {
      const isRemote = !includePublishingWindowFallback && !this.activeCheckContext?.localJoined
      const { reason, message, remoteCheck } = getLatestStablePreflightErrorSpec(
        latest.notReady,
        isRemote
      )
      throw new ReleaseFeedPreflightError(reason, 'default', message, remoteCheck)
    }
    return this.pinResolvedReleaseTag(
      latest.tag,
      team,
      [latest.tag],
      `[updater] stable fallback feed pinned: current=${currentVersion}`
    )
  }

  protected async retryPrereleaseFallbackAfterMissingManifest(
    message: string,
    userInitiated: boolean | undefined,
    source: CheckFailureSource,
    failureKey: string,
    sourceError?: unknown
  ): Promise<boolean> {
    const attemptId = this.activeUpdateCheckAttemptId
    if (attemptId === null || !isMissingUpdateManifestFailure(message)) {
      return false
    }
    const isActive = () => this.isActiveUpdateCheckAttempt(attemptId)
    const late =
      !this.pendingPrereleaseFallback && this.activeCheckContext?.localJoined
        ? this.activeCheckContext.prereleaseFallback
        : undefined
    if (late) {
      const probe = (tags: readonly string[]) =>
        resolveFirstReadyManifestTag(tags, app.getVersion(), isActive)
      const resolved = await resolveLatePrereleaseFallback(late, probe, isActive)
      if (resolved === 'retired' || this.pendingPrereleaseFallback?.retryLaunched) {
        return true
      }
      this.pendingPrereleaseFallback = resolved
    }
    const fb = this.pendingPrereleaseFallback
    if (!fb || fb.retryLaunched) {
      return false
    }
    // A published tag may lack its manifest briefly; retry once on the previous feed for normal not-available handling.
    armPrereleaseFallbackRetry(fb, userInitiated, source, failureKey, sourceError)
    const url = getReleaseDownloadUrl(fb.fallbackTag)
    console.info(`[updater] prerelease manifest missing for ${fb.primaryTag}; retrying → ${url}`)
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
        if (!isActive()) {
          return
        }
        const fallbackMessage = String(err?.message ?? err)
        this.userInitiatedCheck = userInitiated ? false : this.userInitiatedCheck
        this.backgroundCheckLaunchPending = userInitiated
          ? this.backgroundCheckLaunchPending
          : false
        this.markMissingManifestPrereleaseFallbackPromiseHandled(fallbackMessage)
        this.consumeMissingManifestPrereleaseFallbackResult()
        void this.sendCheckFailureStatus(fallbackMessage, userInitiated, 'fallback-promise', err)
      })
    return true
  }
}
