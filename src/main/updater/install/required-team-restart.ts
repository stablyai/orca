import { app } from 'electron'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import { TeamUpdateRestartController } from '../lifecycle/team-update-restart'
import type { TeamUpdateRestartScope } from '../lifecycle/team-update-restart-record'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import type { QuitTimeInstall } from './quit-time-install'

const DEFAULT_RESTART_DEADLINE_HOURS = 24

export type TeamRestartOptions = {
  scope: () => TeamUpdateRestartScope | undefined
  hasWorkingAgents: () => boolean | Promise<boolean>
  isBackendMovingChat?: () => Promise<boolean>
}

/** The restart a team requires once its version is downloaded: when it is due and what it shows. */
export class RequiredTeamRestart {
  private options: TeamRestartOptions | undefined
  private readonly restart: TeamUpdateRestartController

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      status: UpdateStatusPublisher
      teamRules: TeamUpdateRules
      quitTimeInstall: QuitTimeInstall
      install: (isCurrent: () => boolean) => void
    }
  ) {
    const { settings, status, teamRules, install } = updater
    this.restart = new TeamUpdateRestartController({
      scope: () => this.scope(),
      deadlineHours: (version) =>
        settings.areAutomaticUpdatesKnown() &&
        status.current.state === 'downloaded' &&
        !status.current.installing &&
        status.current.version === version &&
        teamRules.requires(version)
          ? (settings.teamPolicy()?.restartDeadlineHours ?? DEFAULT_RESTART_DEADLINE_HOURS)
          : undefined,
      hasWorkingAgents: () => this.options?.hasWorkingAgents() ?? false,
      isBackendMovingChat: () => this.options?.isBackendMovingChat?.(),
      publish: (version, teamRestart) => {
        if (status.current.state === 'downloaded' && status.current.version === version) {
          status.send({
            ...status.current,
            ...teamRules.requiredStatusFields(),
            teamRestart
          })
        }
      },
      install
    })
  }

  connect(options: TeamRestartOptions | undefined): void {
    this.options = options
  }

  scope(): TeamUpdateRestartScope | undefined {
    return this.options?.scope()
  }

  snooze(): Promise<void> {
    return this.restart.snooze()
  }

  /** Drops the planned restart after a policy change; returns whether it was planned again. */
  invalidate(): boolean {
    const { status, teamRules } = this.updater
    this.restart.cancel()
    const { current } = status
    if (current.state !== 'downloaded' || !current.requiredByTeam || current.installing) {
      return false
    }
    const {
      teamRestart: _restart,
      requiredByTeam: _team,
      requiredByOrca: _orca,
      ...download
    } = current
    if (teamRules.requires(download.version)) {
      this.publishDownload(download)
      return true
    }
    status.send(download)
    return false
  }

  publishDownload(download: Extract<UpdateStatus, { state: 'downloaded' }>): void {
    const { settings, status, teamRules, quitTimeInstall } = this.updater
    quitTimeInstall.excludeRequiredDownload(download.version)
    status.send({ ...download, ...teamRules.requiredStatusFields() })
    if (!settings.areAutomaticUpdatesKnown()) {
      return
    }
    void this.restart.verified(download.version, app.getVersion()).catch((error) => {
      console.warn('[updater] Could not save team restart state:', error)
    })
  }

  /** Counts this restart against the team's limit; resolves to whether it may go ahead. */
  recordAttempt(version: string, automatic: boolean): Promise<boolean> {
    return this.restart.recordAttempt(version, automatic).catch((error) => {
      console.warn('[updater] Could not record team install attempt:', error)
      return !automatic
    })
  }

  /** Force repeated failures through the preload abort relay or identical retries leave the renderer stuck at its restart checkpoint. */
  sendInstallFailure(failure: UpdateStatus): void {
    const { status, teamRules } = this.updater
    const version = status.pendingInstallVersion()
    const shown =
      failure.state === 'error' && teamRules.requires(version) && this.restart.exhausted(version)
        ? { ...failure, version, ...teamRules.requiredStatusFields(), retryable: false }
        : failure
    status.send(shown.state === 'error' ? { ...shown, failurePhase: 'install' } : shown, {
      force: true
    })
  }
}
