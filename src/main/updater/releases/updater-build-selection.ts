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
import { compareVersions } from './updater-fallback'
import {
  predatesSqliteProfileStorage,
  PROFILE_STATE_LATEST_JSON_ROLLBACK_COMMAND
} from '../../../shared/updater/profile-state-build-compatibility'
import { listReleaseBuilds, resolveTargetBuild } from './updater-release-builds'
import { ReleaseBuildListCache, type ReleaseBuildListOptions } from './updater-release-build-cache'
import { UpdaterMenuChecks } from '../lifecycle/updater-menu-checks'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { UpdaterCodedError, updaterErrorMessage } from '../lifecycle/updater-coded-error'
import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import { getPlatformManifestName, requestReleaseHead } from './updater-release-readiness'

function profileStateRollbackError(targetVersion: string): UpdaterCodedError | null {
  return predatesSqliteProfileStorage(app.getVersion(), targetVersion)
    ? new UpdaterCodedError('profileStateRollbackRequired', {
        command: PROFILE_STATE_LATEST_JSON_ROLLBACK_COMMAND
      })
    : null
}

export abstract class UpdaterBuildSelection extends UpdaterMenuChecks {
  private readonly releaseBuildCache = new ReleaseBuildListCache((channel) =>
    listReleaseBuilds(channel)
  )

  protected async checkForLocalBuildFromMenu(): Promise<void> {
    if (process.platform !== 'darwin') {
      this.sendLocalBuildErrorAndRestore(
        'Local build switching is currently available only on macOS.',
        true
      )
      return
    }
    if (this.currentStatus.state === 'checking' || this.currentStatus.state === 'downloading') {
      return
    }
    if (this.localBuildSelectionInProgress) {
      return
    }
    this.localBuildSelectionInProgress = true
    try {
      const [{ chooseLocalBuild }, { startLocalBuildFeed }] = await Promise.all([
        import('../../local-builds/local-build-switch'),
        import('../../local-builds/local-build-feed-server')
      ])
      const candidate = await chooseLocalBuild(this.getMainWindow)
      if (!candidate) {
        return
      }
      const compatibilityError = profileStateRollbackError(candidate.version)
      if (compatibilityError) {
        await candidate.close()
        throw compatibilityError
      }
      this.closeLocalBuildFeed()
      const feed = await startLocalBuildFeed(candidate)
      this.activeLocalBuildFeed = feed
      this.activeUpdateSource = 'local'
      this.clearPrereleaseFallbackContext()
      this.clearPublishingWindowLastGoodCheck()
      this.clearAvailableUpdateContext()
      this.delayedUpdate = null
      this.activeUpdateNudgeId = null
      this.userInitiatedCheck = true
      this.sendStatus({ state: 'checking', userInitiated: true })

      const updater = this.getAutoUpdater()
      updater.allowDowngrade = true
      updater.disableDifferentialDownload = true
      updater.setFeedURL(getGenericUpdateFeedOptions(feed.url))
      const attemptId = this.beginUpdateCheckAttempt()
      this.markUpdateCheckLaunched(attemptId)
      await updater.checkForUpdates()
      this.handleSettledUpdateCheckPromise(attemptId)
    } catch (error) {
      this.userInitiatedCheck = false
      this.sendLocalBuildErrorAndRestore(updaterErrorMessage(error), true)
    } finally {
      this.localBuildSelectionInProgress = false
    }
  }

  protected async listAvailableReleaseBuilds(
    channel: ReleaseChannel,
    options?: ReleaseBuildListOptions
  ): Promise<ReleaseBuild[]> {
    return this.releaseBuildCache.list(channel, options)
  }

  /** Pin any published channel/tag, including deliberate downgrades that keep the daemon protocol. */
  protected async checkForPinnedBuild(channel: ReleaseChannel, tag: string): Promise<void> {
    if (!app.isPackaged) {
      this.sendStatus({ state: 'not-available', userInitiated: true })
      return
    }
    // Enforce platform artifact availability in main; renderer-disabled options do not protect IPC.
    if (!isChannelSupportedOnPlatform(channel, process.platform, process.arch)) {
      this.sendStatus({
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
      this.sendStatus({
        state: 'error',
        ...updaterCodedMessage('unsignedDevChannel', { channel: RELEASE_CHANNEL_LABELS[channel] }),
        userInitiated: true
      })
      return
    }
    if (this.currentStatus.state === 'checking' || this.currentStatus.state === 'downloading') {
      return
    }
    if (this.localBuildSelectionInProgress || this.pinnedBuildSelectionInProgress) {
      return
    }
    this.pinnedBuildSelectionInProgress = true
    try {
      const target = resolveTargetBuild(channel, tag)
      const compatibilityError = profileStateRollbackError(target.version)
      if (compatibilityError) {
        throw compatibilityError
      }
      if (compareVersions(target.version, app.getVersion()) === 0) {
        this.sendSettledCheckStatus({ state: 'not-available', userInitiated: true })
        return
      }
      this.closeLocalBuildFeed()
      this.activeUpdateSource = hasDedicatedReleaseRepo(channel) ? channel : 'release'
      this.isPinnedBuildActive = true
      this.clearPrereleaseFallbackContext()
      this.clearPublishingWindowLastGoodCheck()
      this.clearAvailableUpdateContext()
      this.delayedUpdate = null
      this.activeUpdateNudgeId = null
      this.userInitiatedCheck = true
      this.sendStatus({ state: 'checking', userInitiated: true })

      // Begin the pinned attempt before any async probe so a failing background preflight
      // cannot clear isPinnedBuildActive / allowDowngrade while we await HEAD.
      const attemptId = this.beginUpdateCheckAttempt()
      let useLegacyWindowsChannel = false
      if (process.platform === 'win32' && !hasDedicatedReleaseRepo(channel)) {
        // Pre-bridge historical tags only published latest*.yml; only fall back on a confirmed 404
        // so bridge/post-switch releases always read stable*.yml.
        const bridgeHead = await requestReleaseHead(
          `${target.feedUrl}/${getPlatformManifestName()}`,
          'manual'
        )
        if (!this.isActiveUpdateCheckAttempt(attemptId)) {
          return
        }
        useLegacyWindowsChannel = bridgeHead?.statusCode === 404
      }
      const updater = this.getAutoUpdater()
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
      this.availableReleaseUrl = target.feedUrl
      this.markUpdateCheckLaunched(attemptId)
      await updater.checkForUpdates()
      this.handleSettledUpdateCheckPromise(attemptId)
    } catch (error) {
      this.userInitiatedCheck = false
      this.clearAvailableUpdateContext()
      this.restoreReleaseUpdateSource()
      this.sendSettledCheckStatus({
        state: 'error',
        ...updaterErrorMessage(error),
        userInitiated: true
      })
    } finally {
      this.pinnedBuildSelectionInProgress = false
    }
  }
}
