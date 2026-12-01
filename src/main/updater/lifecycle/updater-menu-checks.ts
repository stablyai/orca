import { app } from 'electron'
import { isMacInstallRequested } from '../mac-install/updater-mac-install'
import type { UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import {
  isTeamUpdatesDisabled,
  managesUpdates,
  releaseSelectionPolicy
} from '../releases/updater-release-policy'
import { pinElectronRemoteTargetFeed } from '../releases/updater-pinned-remote-target'
import { UpdaterScheduling } from './updater-scheduling'
import { isPendingTeamRestart } from './updater-state'

export abstract class UpdaterMenuChecks extends UpdaterScheduling {
  protected checkForUpdatesFromMenu(options?: UpdateCheckOptions): void {
    if (
      this.pendingQuitAndInstallTimer ||
      this.quitAndInstallInProgress ||
      isMacInstallRequested() ||
      this.macInstallerStagingVersion !== null ||
      this.currentStatus.state === 'downloading' ||
      (isPendingTeamRestart(this.currentStatus) && !this.teamPolicyCheckPending)
    ) {
      return
    }
    if (!app.isPackaged) {
      this.sendStatus({ state: 'not-available', userInitiated: true })
      return
    }
    const team = this.getTeamUpdatePolicy?.()
    if (isTeamUpdatesDisabled(team, app.getVersion())) {
      this.sendStatus({
        state: 'error',
        ...updaterCodedMessage('teamUpdatePolicy'),
        userInitiated: true
      })
      return
    }
    if (
      managesUpdates(team) &&
      (options?.localBuild ||
        (options?.targetTag && options?.channel) ||
        options?.includePerfPrerelease)
    ) {
      this.sendStatus({
        state: 'error',
        ...updaterCodedMessage('teamUpdatePolicy'),
        userInitiated: true
      })
      return
    }
    if (options?.localBuild) {
      void this.checkForLocalBuildFromMenu()
      return
    }
    if (options?.targetTag && options.channel) {
      void this.checkForPinnedBuild(options.channel, options.targetTag)
      return
    }
    if (this.localBuildSelectionInProgress || this.pinnedBuildSelectionInProgress) {
      return
    }
    if (this.activeUpdateSource !== 'release' && this.currentStatus.state === 'checking') {
      return
    }
    this.restoreReleaseUpdateSource()

    const checkVariant = this.getUpdateCheckVariant(options)
    if (checkVariant === 'prerelease') {
      this.clearPrereleaseFallbackContext()
      if (team?.updateChannel === undefined) {
        this.enableIncludePrerelease()
      }
    } else if (checkVariant === 'perf') {
      this.clearPrereleaseFallbackContext()
      // Perf checks need prerelease manifests without changing future default/background channels.
      this.enablePrereleaseManifestChecks()
    }

    const checkAlreadyInFlight =
      this.backgroundCheckLaunchPending || this.currentStatus.state === 'checking'
    this.userInitiatedCheck = true
    // Manual checks are campaign-independent; clear the marker so dismiss cannot consume a nudge.
    this.activeUpdateNudgeId = null
    // Acknowledge before feed pinning/events; status equality dedupes broadcasts.
    this.sendStatus({ state: 'checking', userInitiated: true })
    if (checkAlreadyInFlight) {
      this.backgroundCheckPromotedToUserInitiated = true
      this.rearmActiveUpdateCheckStallTimer()
      if (
        checkVariant !== 'default' ||
        options?.ignoreUpdateDelay !== undefined ||
        options?.targetTag !== undefined
      ) {
        // Queue explicit channel, delay-bypass, or targetTag requests after the active check settles.
        this.pendingUserInitiatedCheckAfterInFlight = {
          ...this.getOptionsForUpdateCheckVariant(checkVariant),
          ...(options?.ignoreUpdateDelay !== undefined
            ? { ignoreUpdateDelay: options.ignoreUpdateDelay }
            : {}),
          ...(options?.targetTag !== undefined ? { targetTag: options.targetTag } : {})
        }
      }
      return
    }

    // Set only for a fresh launch so an unconsumed bypass cannot leak into a later background check.
    this.ignoreUpdateDelayOnce = Boolean(options?.ignoreUpdateDelay)
    const attemptId = this.beginUpdateCheckAttempt()
    const autoUpdater = this.getAutoUpdater()
    const launch = (): Promise<unknown> | undefined => {
      if (
        this.pendingQuitAndInstallTimer ||
        this.quitAndInstallInProgress ||
        isMacInstallRequested()
      ) {
        return undefined
      }
      if (!this.isActiveUpdateCheckAttempt(attemptId)) {
        return undefined
      }
      this.markUpdateCheckLaunched(attemptId)
      return autoUpdater.checkForUpdates()
    }
    const run = (
      options?.targetTag
        ? (() => {
            const currentVersion = app.getVersion()
            const selection = releaseSelectionPolicy({
              team,
              variant: checkVariant,
              version: currentVersion,
              includePrerelease: this.includePrereleaseActive,
              memberChannel: this.getReleaseChannelOverride?.() ?? null,
              ignoreDelay: this.ignoreUpdateDelayOnce,
              getUpdateDelayDays: this.getUpdateDelayDays
            })
            this.configureTeamReleaseChannel(team, selection.includePrerelease)
            this.ignoreUpdateDelayOnce = false
            return pinElectronRemoteTargetFeed({
              currentVersion,
              targetTag: options.targetTag,
              variant: checkVariant,
              team,
              includePrerelease: selection.includePrerelease,
              delayDays: selection.delayDays,
              minimumVersion: selection.minimumVersion,
              now: Date.now(),
              isStillActive: () => this.isActiveUpdateCheckAttempt(attemptId),
              onBeforeApply: () => {
                this.clearPrereleaseFallbackContext()
                this.clearPublishingWindowLastGoodCheck()
                this.delayedUpdate = null
              },
              onPinReady: (url, tag, allowPrerelease) => {
                this.getAutoUpdater().allowPrerelease = allowPrerelease
                this.pinTeamApprovedReleaseFeed(url, team, [tag])
              }
            })
          })()
        : this.pinDefaultReleaseFeed(checkVariant)
    ).then((preflightResult) => {
      if (preflightResult === 'not-available') {
        this.settleHeldUpdateCheck(attemptId)
        return false
      }
      return launch()
    })
    void Promise.resolve(run)
      .then((launchResult) => {
        if (launchResult === false) {
          return
        }
        this.handleSettledUpdateCheckPromise(attemptId)
      })
      .catch((err) => {
        if (!this.isActiveUpdateCheckAttempt(attemptId)) {
          return
        }
        this.userInitiatedCheck = false
        void this.sendCheckFailureStatus(String(err?.message ?? err), true, 'promise', err)
      })
  }

  protected abstract checkForLocalBuildFromMenu(): Promise<void>
  protected abstract checkForPinnedBuild(channel: ReleaseChannel, tag: string): Promise<void>
}
