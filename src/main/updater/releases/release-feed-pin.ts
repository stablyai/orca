import { app } from 'electron'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import { UpdaterCodedError } from '../lifecycle/updater-coded-error'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import { ReleaseFeedPreflightError } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import { resolveDefaultReleaseFeed } from './resolve-default-release-feed'
import type { UpdateFeed } from './update-feed'
import { holdForDaemonProtocol } from './updater-daemon-protocol-hold'
import { resolveHostPinnedRemoteTarget } from './updater-pinned-remote-target'
import { managesUpdates } from './updater-release-policy'
import { getReleaseDownloadUrl } from './updater-release-readiness'

/** Picks the release a check looks at and pins the feed to its tag. */
export class ReleaseFeedPin {
  // One-off bypass for the next feed pin; cleared as soon as it is consumed.
  ignoreDelayOnce = false

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      check: UpdateCheckRun
      teamRules: TeamUpdateRules
    }
  ) {}

  async pinDefault(variant: UpdateCheckVariant = 'default'): Promise<'ready' | 'not-available'> {
    const { settings, feed, check, teamRules } = this.updater
    const attemptId = check.attempts.activeId
    // Pin the concrete tag because latest/download can move between check and download; stable checks exclude prereleases.
    const currentVersion = app.getVersion()
    const team = settings.teamPolicy()
    let resolved
    try {
      resolved = await resolveDefaultReleaseFeed({
        currentVersion,
        team,
        variant,
        includePrerelease: feed.includePrerelease,
        memberChannel: settings.memberChannel(),
        ignoreDelay: this.ignoreDelayOnce,
        getUpdateDelayDays: settings.updateDelayDays,
        isStillActive: () => attemptId !== null && check.attempts.isActive(attemptId),
        onPolicyResolved: ({ includePrerelease }) => {
          feed.applyTeamChannel(team, includePrerelease)
          this.ignoreDelayOnce = false
        },
        onDelayResolved: (delayedUpdate) => {
          check.delayedUpdate = delayedUpdate
        }
      })
    } catch (error) {
      check.prereleaseFallback.clear()
      check.publishingWindowLastGood = null
      throw error
    }
    if (resolved.kind === 'cancelled') {
      return 'not-available'
    }
    if (resolved.kind === 'not-available') {
      check.prereleaseFallback.clear()
      check.publishingWindowLastGood = null
      return resolved.daemonProtocolHeldTag
        ? holdForDaemonProtocol(resolved.daemonProtocolHeldTag, currentVersion)
        : 'not-available'
    }
    check.prereleaseFallback.arm(resolved.prereleaseFallback)
    if (resolved.lastGoodTag) {
      // While the newest tag publishes, a verified last-good feed lets electron-updater emit a real result.
      check.publishingWindowLastGood = { lastGoodTag: resolved.lastGoodTag }
      console.info(
        `[updater] release feed pinned to last-good: current=${currentVersion} includePrerelease=${resolved.includePrerelease} → ${resolved.url}`
      )
    } else {
      check.publishingWindowLastGood = null
      const label =
        resolved.source === 'stable-fallback'
          ? `stable fallback feed pinned: current=${currentVersion}`
          : `release feed pinned: current=${currentVersion} includePrerelease=${resolved.includePrerelease}`
      console.info(`[updater] ${label} → ${resolved.url}`)
    }
    teamRules.pinApprovedFeed(resolved.url, team, resolved.tags)
    return 'ready'
  }

  /** Pin an exact release tag requested by a paired client; probes only that tag's manifest once. */
  async pinRemoteTarget(
    attemptId: number,
    rawTag: string,
    variant: UpdateCheckVariant
  ): Promise<'ready' | 'not-available'> {
    const { settings, feed, check, teamRules } = this.updater
    const currentVersion = app.getVersion()
    const team = settings.teamPolicy()
    this.ignoreDelayOnce = false
    const result = await resolveHostPinnedRemoteTarget({
      rawTag,
      currentVersion,
      variant,
      team,
      includePrereleaseActive: feed.includePrerelease,
      memberChannel: settings.memberChannel(),
      getUpdateDelayDays: settings.updateDelayDays,
      isStillActive: () => check.attempts.isActive(attemptId)
    })
    if (result.kind === 'invalid-tag') {
      throw new UpdaterCodedError('invalidReleaseTag', { tag: result.tag })
    }
    if (result.kind === 'not-available') {
      check.delayedUpdate = result.delayedUpdate
      return 'not-available'
    }
    if (result.kind === 'not-ready') {
      throw new ReleaseFeedPreflightError(
        'release-not-ready',
        result.channel,
        'Latest release artifacts are not ready'
      )
    }
    if (result.kind === 'unavailable') {
      throw new ReleaseFeedPreflightError(
        'manifest-unavailable',
        variant,
        'Unable to find latest version on GitHub'
      )
    }
    if (result.kind === 'daemon-protocol-held') {
      return holdForDaemonProtocol(result.tag, currentVersion)
    }
    check.delayedUpdate = result.delayedUpdate
    if (managesUpdates(team)) {
      feed.applyTeamChannel(team, result.includePrerelease)
    } else if (result.includePrerelease) {
      feed.allowPrereleaseManifests()
    }
    check.prereleaseFallback.clear()
    check.publishingWindowLastGood = null
    const url = getReleaseDownloadUrl(result.tag)
    console.info(
      `[updater] remote pinned target feed: current=${currentVersion} tag=${result.tag} → ${url}`
    )
    teamRules.pinApprovedFeed(url, team, [result.tag])
    return 'ready'
  }
}
