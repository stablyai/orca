import { app } from 'electron'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { UpdateCheckSchedule } from '../checks/update-check-schedule'
import type { UpdateFeed } from '../releases/update-feed'
import {
  managesUpdates,
  requiresTeamRelease,
  teamAllowsUpdate,
  type TeamUpdateApproval,
  type TeamUpdatePolicy
} from '../releases/updater-release-policy'
import type { AvailableUpdate } from './available-update'
import type { UpdateStatusPublisher } from './update-status-publisher'
import type { UpdaterSettings } from './updater-settings'
import { AUTO_UPDATE_RETRY_INTERVAL_MS } from './updater-state'

/** Which versions the team's policy allows, requires or holds back. */
export class TeamUpdateRules {
  private approval: TeamUpdateApproval | null = null

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      available: AvailableUpdate
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      schedule: UpdateCheckSchedule
      onWithdraw?: () => void
    }
  ) {}

  pinApprovedFeed(
    url: string,
    policy: TeamUpdatePolicy | undefined,
    tags: readonly string[]
  ): void {
    this.approval = { policy, tags }
    this.updater.feed.pointAt(url)
  }

  allows(version: string): boolean {
    const { settings, feed } = this.updater
    const routine = feed.isRoutine
    const policy = settings.teamPolicy()
    return teamAllowsUpdate(policy, this.approval, app.getVersion(), version, routine)
  }

  requires(version: string): boolean {
    return (
      requiresTeamRelease(this.updater.settings.teamPolicy(), app.getVersion(), version) &&
      this.allows(version)
    )
  }

  requiredStatusFields(): { requiredByTeam: true; requiredByOrca?: true } {
    return this.updater.settings.teamPolicy()?.emergency
      ? { requiredByTeam: true, requiredByOrca: true }
      : { requiredByTeam: true }
  }

  defersMacStaging(): boolean {
    return process.platform === 'darwin' && managesUpdates(this.updater.settings.teamPolicy())
  }

  /** Withdraws a version the policy does not allow; returns whether it did. */
  hold(version: string, scheduleRetry = true): boolean {
    if (this.allows(version)) {
      return false
    }
    const { feed, available, check, status, schedule, onWithdraw } = this.updater
    if (feed.loadedUpdater) {
      feed.loadedUpdater.autoInstallOnAppQuit = false
    }
    onWithdraw?.()
    check.stop()
    available.clear()
    feed.restoreRelease()
    status.send({ state: 'error', ...updaterCodedMessage('teamUpdatePolicy') })
    if (scheduleRetry) {
      schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
    return true
  }
}
