import { app } from 'electron'
import {
  getVersionChannel,
  hasDedicatedReleaseRepo,
  isChannelSupportedOnPlatform,
  RELEASE_CHANNEL_LABELS,
  requiresManualDevChannelInstall,
  type ReleaseBuild,
  type ReleaseChannel
} from '../../../shared/updater/release-channel'
import {
  predatesSqliteProfileStorage,
  PROFILE_STATE_LATEST_JSON_ROLLBACK_COMMAND
} from '../../../shared/updater/profile-state-build-compatibility'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import type { AvailableUpdate } from '../lifecycle/available-update'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import { UpdaterCodedError, updaterErrorMessage } from '../lifecycle/updater-coded-error'
import type { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'
import type { UpdateFeed } from '../releases/update-feed'
import { compareVersions } from '../releases/updater-fallback'
import {
  ReleaseBuildListCache,
  type ReleaseBuildListOptions
} from '../releases/updater-release-build-cache'
import { listReleaseBuilds, resolveTargetBuild } from '../releases/updater-release-builds'
import { getPlatformManifestName, requestReleaseHead } from '../releases/updater-release-readiness'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import type { UpdateCheckResults } from './update-check-results'
import type { UpdateCheckRun } from './update-check-run'

function profileStateRollbackError(targetVersion: string): UpdaterCodedError | null {
  return predatesSqliteProfileStorage(app.getVersion(), targetVersion)
    ? new UpdaterCodedError('profileStateRollbackRequired', {
        command: PROFILE_STATE_LATEST_JSON_ROLLBACK_COMMAND
      })
    : null
}

/** Switches to a build someone chose: a local one, or any published channel and tag. */
export class ChosenBuildChecks {
  private readonly releaseBuildCache = new ReleaseBuildListCache((channel) =>
    listReleaseBuilds(channel)
  )

  constructor(
    private readonly updater: {
      feed: UpdateFeed
      available: AvailableUpdate
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      results: UpdateCheckResults
      nudges: UpdateNudgeCampaign
    }
  ) {}

  async checkLocalBuild(): Promise<void> {
    const { feed, available, check, status, results, nudges } = this.updater
    if (process.platform !== 'darwin') {
      status.sendLocalBuildError(
        'Local build switching is currently available only on macOS.',
        true
      )
      return
    }
    if (status.current.state === 'checking' || status.current.state === 'downloading') {
      return
    }
    if (feed.isSelectingLocalBuild) {
      return
    }
    feed.isSelectingLocalBuild = true
    try {
      const [{ chooseLocalBuild }, { startLocalBuildFeed }] = await Promise.all([
        import('../../local-builds/local-build-switch'),
        import('../../local-builds/local-build-feed-server')
      ])
      const candidate = await chooseLocalBuild(status.getMainWindow)
      if (!candidate) {
        return
      }
      const compatibilityError = profileStateRollbackError(candidate.version)
      if (compatibilityError) {
        await candidate.close()
        throw compatibilityError
      }
      feed.closeLocalBuild()
      const localBuild = await startLocalBuildFeed(candidate)
      feed.useLocalBuild(localBuild)
      check.prereleaseFallback.clear()
      check.publishingWindowLastGood = null
      available.clear()
      check.delayedUpdate = null
      nudges.setActive(null)
      check.userInitiated = true
      status.send({ state: 'checking', userInitiated: true })

      const updater = feed.autoUpdater()
      updater.allowDowngrade = true
      updater.disableDifferentialDownload = true
      updater.setFeedURL(getGenericUpdateFeedOptions(localBuild.url))
      const attemptId = check.begin()
      await check.launch(attemptId)
      results.settleAfterGrace(attemptId)
    } catch (error) {
      check.userInitiated = false
      status.sendLocalBuildError(updaterErrorMessage(error), true)
    } finally {
      feed.isSelectingLocalBuild = false
    }
  }

  async list(channel: ReleaseChannel, options?: ReleaseBuildListOptions): Promise<ReleaseBuild[]> {
    return this.releaseBuildCache.list(channel, options)
  }

  /** Pin any published channel/tag, including deliberate downgrades that keep the daemon protocol. */
  async checkPinnedBuild(channel: ReleaseChannel, tag: string): Promise<void> {
    const { feed, available, check, status, results, nudges } = this.updater
    if (!app.isPackaged) {
      status.send({ state: 'not-available', userInitiated: true })
      return
    }
    // Enforce platform artifact availability in main; renderer-disabled options do not protect IPC.
    if (!isChannelSupportedOnPlatform(channel, process.platform, process.arch)) {
      status.send({
        state: 'error',
        ...updaterCodedMessage('channelUnsupportedPlatform', {
          channel: RELEASE_CHANNEL_LABELS[channel]
        }),
        userInitiated: true
      })
      return
    }
    // Cross-signature dev-channel jumps need one manual install; explain before an opaque INVALID_SIGNATURE download failure.
    if (
      requiresManualDevChannelInstall({
        platform: process.platform,
        runningChannel: getVersionChannel(app.getVersion()),
        targetChannel: channel
      })
    ) {
      status.send({
        state: 'error',
        ...updaterCodedMessage('unsignedDevChannel', { channel: RELEASE_CHANNEL_LABELS[channel] }),
        userInitiated: true
      })
      return
    }
    if (status.current.state === 'checking' || status.current.state === 'downloading') {
      return
    }
    if (feed.isSelectingBuild) {
      return
    }
    feed.isSelectingPinnedBuild = true
    try {
      const target = resolveTargetBuild(channel, tag)
      const compatibilityError = profileStateRollbackError(target.version)
      if (compatibilityError) {
        throw compatibilityError
      }
      if (compareVersions(target.version, app.getVersion()) === 0) {
        status.sendSettledCheck({ state: 'not-available', userInitiated: true })
        return
      }
      feed.closeLocalBuild()
      feed.source = hasDedicatedReleaseRepo(channel) ? channel : 'release'
      feed.isPinnedBuild = true
      check.prereleaseFallback.clear()
      check.publishingWindowLastGood = null
      available.clear()
      check.delayedUpdate = null
      nudges.setActive(null)
      check.userInitiated = true
      status.send({ state: 'checking', userInitiated: true })

      // Begin the pinned attempt before any async probe so a failing background preflight
      // cannot clear isPinnedBuild / allowDowngrade while we await HEAD.
      const attemptId = check.begin()
      let useLegacyWindowsChannel = false
      if (process.platform === 'win32' && !hasDedicatedReleaseRepo(channel)) {
        // Pre-bridge historical tags only published latest*.yml; only fall back on a confirmed 404
        // so bridge/post-switch releases always read stable*.yml.
        const bridgeHead = await requestReleaseHead(
          `${target.feedUrl}/${getPlatformManifestName()}`,
          'manual'
        )
        if (!check.attempts.isActive(attemptId)) {
          return
        }
        useLegacyWindowsChannel = bridgeHead?.statusCode === 404
      }
      const updater = feed.autoUpdater()
      // Explicit older-tag jumps must bypass newer-only filtering.
      updater.allowDowngrade = true
      updater.disableDifferentialDownload = true
      updater.allowPrerelease = true
      console.info(`[updater] pinned to ${channel} build ${target.tag} → ${target.feedUrl}`)
      updater.setFeedURL(
        getGenericUpdateFeedOptions(target.feedUrl, {
          releaseChannel: channel,
          useLegacyWindowsChannel
        })
      )
      available.releaseUrl = target.feedUrl
      await check.launch(attemptId)
      results.settleAfterGrace(attemptId)
    } catch (error) {
      check.userInitiated = false
      available.clear()
      feed.restoreRelease()
      status.sendSettledCheck({
        state: 'error',
        ...updaterErrorMessage(error),
        userInitiated: true
      })
    } finally {
      feed.isSelectingPinnedBuild = false
    }
  }

  /** Abandon only an unacted local/pinned update and restore the release feed. */
  dismiss(): void {
    const { feed, available, status } = this.updater
    if (feed.isRoutine) {
      return
    }
    if (feed.isSelectingBuild) {
      return
    }
    // Downloading/downloaded cards still own the pinned feed and downgrade permission.
    if (status.current.state !== 'available') {
      return
    }
    available.clear()
    feed.restoreRelease()
    // Clear available status or Retry could download the abandoned version from the restored feed.
    status.send({ state: 'idle' })
  }
}
