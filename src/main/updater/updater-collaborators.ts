import type { UpdateCheckOptions } from '#shared/updater/update-status-types'
import { ChosenBuildChecks } from './checks/chosen-build-checks'
import { UpdateCheckFailures } from './checks/update-check-failures'
import { UpdateCheckMonitors } from './checks/update-check-monitors'
import { UpdateCheckResults } from './checks/update-check-results'
import { UpdateCheckRun } from './checks/update-check-run'
import { UpdateCheckSchedule } from './checks/update-check-schedule'
import { UpdateChecks } from './checks/update-checks'
import { AutomaticIdleRestart } from './install/automatic-idle-restart'
import { InstallHandoff } from './install/install-handoff'
import { InstallPreparation } from './install/install-preparation'
import { InstallRequests } from './install/install-requests'
import { MacStagingWatch } from './install/mac-staging-watch'
import { QuitTimeInstall } from './install/quit-time-install'
import { RequiredTeamRestart } from './install/required-team-restart'
import { UpdateInstaller } from './install/update-installer'
import { AvailableUpdate } from './lifecycle/available-update'
import { TeamUpdateRules } from './lifecycle/team-update-rules'
import { UpdateDownloads } from './lifecycle/update-downloads'
import { UpdateStatusPublisher } from './lifecycle/update-status-publisher'
import { UpdaterSettings } from './lifecycle/updater-settings'
import { UpdateNudgeCampaign } from './nudges/update-nudge-campaign'
import { ReleaseFeedPin } from './releases/release-feed-pin'
import { UpdateFeed } from './releases/update-feed'

export type UpdaterCollaborators = ReturnType<typeof createUpdaterCollaborators>

/** Builds the parts of the updater, each from the ones before it; a function reaches a later part. */
export function createUpdaterCollaborators() {
  // What is offered, and what is shown about it.
  const settings = new UpdaterSettings()
  const feed = new UpdateFeed()
  const nudges = new UpdateNudgeCampaign()
  const available = new AvailableUpdate(feed)
  const check = new UpdateCheckRun({ feed, onStall: () => results.settleStalled() })
  const status = new UpdateStatusPublisher({
    settings,
    feed,
    available,
    check,
    nudges,
    checkFromMenu: (options: UpdateCheckOptions) => checks.checkFromMenu(options)
  })
  const schedule = new UpdateCheckSchedule({
    settings,
    feed,
    available,
    status,
    runBackgroundCheck: () => checks.runInBackground()
  })
  const teamRules = new TeamUpdateRules({
    settings,
    feed,
    available,
    check,
    status,
    schedule,
    onWithdraw: () => downloads.invalidateActiveAttempt()
  })
  const handoff = new InstallHandoff()
  const macStaging = new MacStagingWatch(status)

  // Checking.
  const results: UpdateCheckResults = new UpdateCheckResults({
    feed,
    available,
    check,
    status,
    schedule,
    nudges,
    reportCheckFailure: (message, userInitiated) => void failures.report(message, userInitiated)
  })
  const failures: UpdateCheckFailures = new UpdateCheckFailures({
    settings,
    feed,
    available,
    check,
    status,
    schedule,
    results,
    nudges
  })
  const chosenBuilds = new ChosenBuildChecks({ feed, available, check, status, results, nudges })
  const checks: UpdateChecks = new UpdateChecks({
    settings,
    feed,
    check,
    status,
    schedule,
    results,
    failures,
    teamRules,
    feedPin: new ReleaseFeedPin({ settings, feed, check, teamRules }),
    chosenBuilds,
    nudges,
    handoff,
    macStaging,
    onDownloadedBackgroundCheck: () => automaticIdleRestart.retryIfHeld()
  })
  const monitors = new UpdateCheckMonitors({
    settings,
    check,
    status,
    schedule,
    results,
    checks,
    teamRules,
    nudges,
    invalidateActiveDownload: () => downloads.invalidateActiveAttempt()
  })

  // Installing.
  const quitTimeInstall = new QuitTimeInstall({ settings, feed, status, teamRules })
  const requiredRestart: RequiredTeamRestart = new RequiredTeamRestart({
    settings,
    status,
    teamRules,
    quitTimeInstall,
    install: (isCurrent) => installs.request('team-policy', isCurrent)
  })
  const preparation = new InstallPreparation({
    settings,
    status,
    teamRules,
    handoff,
    requiredRestart,
    onAutomaticInstallHeld: (version) => automaticIdleRestart.onHeld(version),
    onAutomaticInstallCancelled: (version) => automaticIdleRestart.onCancelled(version)
  })
  const installer = new UpdateInstaller({
    settings,
    feed,
    check,
    status,
    handoff,
    preparation,
    quitTimeInstall,
    requiredRestart
  })
  const installs: InstallRequests = new InstallRequests({
    settings,
    feed,
    available,
    check,
    status,
    teamRules,
    handoff,
    preparation,
    quitTimeInstall,
    requiredRestart,
    installer,
    onNonAutomaticRequest: () => automaticIdleRestart.yieldToNonAutomaticRequest()
  })
  const automaticIdleRestart = new AutomaticIdleRestart({
    settings,
    feed,
    available,
    status,
    teamRules,
    quitTimeInstall,
    handoff,
    requestInstall: (isCurrent) => installs.request('automatic', isCurrent)
  })
  const downloads = new UpdateDownloads({
    settings,
    feed,
    available,
    check,
    status,
    schedule,
    teamRules,
    quitTimeInstall,
    requiredRestart,
    macStaging,
    handoff,
    preparation,
    installs,
    automaticIdleRestart,
    recheck: (options) => checks.checkFromMenu(options)
  })

  return {
    settings,
    feed,
    nudges,
    available,
    check,
    status,
    schedule,
    teamRules,
    handoff,
    macStaging,
    results,
    failures,
    chosenBuilds,
    checks,
    monitors,
    quitTimeInstall,
    requiredRestart,
    preparation,
    installer,
    installs,
    automaticIdleRestart,
    downloads
  }
}
