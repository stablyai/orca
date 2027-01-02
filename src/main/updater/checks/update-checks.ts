import { app } from 'electron'
import { withUpdaterSpan } from '../../observability/instrumentation'
import type { UpdateCheckOptions } from '#shared/updater/update-status-types'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { InstallHandoff } from '../install/install-handoff'
import type { MacStagingWatch } from '../install/mac-staging-watch'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import { isPendingTeamRestart } from '../lifecycle/updater-state'
import type { UpdateCheckVariant } from '../lifecycle/updater-types'
import type { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'
import type { ReleaseFeedPin } from '../releases/release-feed-pin'
import type { UpdateFeed } from '../releases/update-feed'
import { isTeamUpdatesDisabled, managesUpdates } from '../releases/updater-release-policy'
import type { ChosenBuildChecks } from './chosen-build-checks'
import type { UpdateCheckFailures } from './update-check-failures'
import type { UpdateCheckResults } from './update-check-results'
import type { UpdateCheckRun } from './update-check-run'
import type { UpdateCheckSchedule } from './update-check-schedule'

function optionsForVariant(variant: UpdateCheckVariant): UpdateCheckOptions {
  switch (variant) {
    case 'perf':
      return { includePrerelease: true, includePerfPrerelease: true }
    case 'prerelease':
      return { includePrerelease: true }
    case 'default':
      return { includePrerelease: false }
  }
}

/** Starts the checks Orca runs by itself and the ones a person or paired client asks for. */
export class UpdateChecks {
  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      schedule: Pick<
        UpdateCheckSchedule,
        'clearTeamPolicyCheckPending' | 'isTeamPolicyCheckPending'
      >
      results: UpdateCheckResults
      failures: Pick<UpdateCheckFailures, 'report'>
      teamRules: Pick<TeamUpdateRules, 'hold'>
      feedPin: ReleaseFeedPin
      chosenBuilds: Pick<ChosenBuildChecks, 'checkLocalBuild' | 'checkPinnedBuild'>
      nudges: Pick<UpdateNudgeCampaign, 'getPendingId' | 'isAwaitingOutcome' | 'setActive'>
      handoff: Pick<InstallHandoff, 'isAdmitted'>
      macStaging: Pick<MacStagingWatch, 'version'>
      onDownloadedBackgroundCheck?: () => void
    }
  ) {}

  /** Returns false when the check was deferred instead of launched. */
  runInBackground(requestedNudgeId?: string | null): boolean {
    const {
      settings,
      feed,
      check,
      status,
      schedule,
      results,
      failures,
      teamRules,
      feedPin,
      nudges,
      handoff,
      macStaging
    } = this.updater
    if (!settings.areBackgroundChecksEnabled()) {
      return false
    }
    if (handoff.isAdmitted) {
      return false
    }
    const isNewNudgeRequest =
      (requestedNudgeId !== undefined && requestedNudgeId !== null) || nudges.isAwaitingOutcome
    const nudgeId = requestedNudgeId !== undefined ? requestedNudgeId : nudges.getPendingId()
    const downloadedBlocksCheck =
      status.current.state === 'downloaded' &&
      !schedule.isTeamPolicyCheckPending &&
      !isNewNudgeRequest
    if (
      feed.isSelectingBuild ||
      check.launchPending ||
      status.current.state === 'checking' ||
      macStaging.version !== null ||
      status.current.state === 'downloading' ||
      downloadedBlocksCheck ||
      (isPendingTeamRestart(status.current) && !schedule.isTeamPolicyCheckPending)
    ) {
      if (downloadedBlocksCheck && !isPendingTeamRestart(status.current)) {
        this.updater.onDownloadedBackgroundCheck?.()
      }
      return false
    }
    // An idle pin owns the feed until it becomes disallowed by an active team policy.
    if (!feed.isRoutine && !teamRules.hold(status.pendingInstallVersion(), false)) {
      return false
    }
    if (!app.isPackaged) {
      status.send({ state: 'not-available' })
      return false
    }
    schedule.clearTeamPolicyCheckPending()
    // Set the campaign before events; persist its ID so the card remains dismissible after relaunch.
    nudges.setActive(nudgeId)
    const attemptId = check.beginInBackground()
    const launch = (): Promise<unknown> | undefined => {
      if (handoff.isAdmitted) {
        return undefined
      }
      if (!check.attempts.isActive(attemptId)) {
        return undefined
      }
      if (
        settings.isTeamUpdatesDisabled() ||
        (!settings.areBackgroundChecksEnabled() && !check.promotedToUserInitiated)
      ) {
        results.cancelBackgroundCheck({
          includeUserInitiated: settings.isTeamUpdatesDisabled()
        })
        return undefined
      }
      return check.launch(attemptId)
    }
    const run = feedPin
      .pinDefault()
      .then((preflightResult) =>
        preflightResult === 'not-available' ? results.settleHeld(attemptId) : launch()
      )
    void Promise.resolve(run)
      .then(() => results.settleAfterGrace(attemptId))
      .catch((err) => {
        if (!check.attempts.isActive(attemptId)) {
          return
        }
        const wasUserInitiated = check.settledUserInitiated
        check.forgetLaunch()
        void failures.report(String(err?.message ?? err), wasUserInitiated, 'promise', err)
      })
    return true
  }

  checkInBackground(): void {
    // This span measures launch, not check outcome; dashboards must filter updater.outcome=launched.
    void withUpdaterSpan({ stage: 'check' }, async (span) => {
      span.setAttribute('updater.outcome', 'launched')
      this.runInBackground()
    })
  }

  checkFromMenu(options?: UpdateCheckOptions): void {
    const {
      settings,
      feed,
      check,
      status,
      schedule,
      results,
      failures,
      feedPin,
      chosenBuilds,
      nudges,
      handoff,
      macStaging
    } = this.updater
    if (
      handoff.isAdmitted ||
      macStaging.version !== null ||
      status.current.state === 'downloading' ||
      (isPendingTeamRestart(status.current) && !schedule.isTeamPolicyCheckPending)
    ) {
      return
    }
    if (!app.isPackaged) {
      status.send({ state: 'not-available', userInitiated: true })
      return
    }
    const team = settings.teamPolicy()
    if (isTeamUpdatesDisabled(team, app.getVersion())) {
      status.send({
        state: 'error',
        ...updaterCodedMessage('teamUpdatePolicy'),
        userInitiated: true
      })
      return
    }
    if (
      managesUpdates(team) &&
      (options?.localBuild ||
        (options?.targetTag && options.channel) ||
        options?.includePerfPrerelease)
    ) {
      status.send({
        state: 'error',
        ...updaterCodedMessage('teamUpdatePolicy'),
        userInitiated: true
      })
      return
    }
    if (options?.localBuild) {
      void chosenBuilds.checkLocalBuild()
      return
    }
    if (options?.targetTag && options.channel) {
      void chosenBuilds.checkPinnedBuild(options.channel, options.targetTag)
      return
    }
    if (feed.isSelectingBuild) {
      return
    }
    if (feed.source !== 'release' && status.current.state === 'checking') {
      return
    }
    feed.restoreRelease()

    const targetTag = options?.targetTag?.trim() || undefined
    const checkVariant = settings.checkVariant(options)
    if (checkVariant === 'prerelease') {
      check.prereleaseFallback.clear()
      if (team?.updateChannel === undefined) {
        feed.followPrereleases()
      }
    } else if (checkVariant === 'perf') {
      check.prereleaseFallback.clear()
      // Perf checks need prerelease manifests without changing future default/background channels.
      feed.allowPrereleaseManifests()
    }

    const checkAlreadyInFlight = check.launchPending || status.current.state === 'checking'
    check.claimForUser()
    // Manual checks are campaign-independent; clear the marker so dismiss cannot consume a nudge.
    nudges.setActive(null)
    // Acknowledge before feed pinning/events; status equality dedupes broadcasts.
    status.send({ state: 'checking', userInitiated: true })
    if (checkAlreadyInFlight) {
      check.promoteToUserInitiated()
      if (
        checkVariant !== 'default' ||
        options?.ignoreUpdateDelay !== undefined ||
        targetTag !== undefined
      ) {
        // Queue explicit channel, delay-bypass, or pinned targetTag requests after the active check settles.
        check.queueUserCheck({
          ...optionsForVariant(checkVariant),
          ...(options?.ignoreUpdateDelay !== undefined
            ? { ignoreUpdateDelay: options.ignoreUpdateDelay }
            : {}),
          ...(targetTag !== undefined ? { targetTag } : {})
        })
      }
      return
    }

    // Set only for a fresh launch so an unconsumed bypass cannot leak into a later background check.
    feedPin.setIgnoreDelayOnce(Boolean(options?.ignoreUpdateDelay))
    const attemptId = check.begin()
    const launch = (): Promise<unknown> | undefined => {
      if (handoff.isAdmitted) {
        return undefined
      }
      return check.launch(attemptId)
    }
    const preflight = targetTag
      ? feedPin.pinRemoteTarget(attemptId, targetTag, checkVariant)
      : feedPin.pinDefault(checkVariant)
    const run = preflight.then((preflightResult) => {
      if (preflightResult === 'not-available') {
        results.settleHeld(attemptId)
        return false
      }
      return launch()
    })
    void Promise.resolve(run)
      .then((launchResult) => {
        if (launchResult === false) {
          return
        }
        results.settleAfterGrace(attemptId)
      })
      .catch((err) => {
        if (!check.attempts.isActive(attemptId)) {
          return
        }
        check.releaseFromUser()
        void failures.report(String(err?.message ?? err), true, 'promise', err)
      })
  }
}
