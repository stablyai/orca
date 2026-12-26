import { app } from 'electron'
import type { AppUpdateOutcomeReason } from '../../../shared/telemetry/schemas/telemetry-updater-event-schemas'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import {
  classifyUpdaterInstallFailure,
  trackUpdaterOutcome
} from '../../telemetry/updater-telemetry'
import type { LinuxPackageType } from '../linux-package/linux-update-package-type'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import { TeamUpdateRestartController } from '../lifecycle/team-update-restart'
import type { TeamUpdateRestartScope } from '../lifecycle/team-update-restart-record'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import type { UpdateInstallTrigger } from '../lifecycle/updater-state'
import type { QuitTimeInstall } from './quit-time-install'

const DEFAULT_RESTART_DEADLINE_HOURS = 24
const INSTALL_CODES: Record<string, AppUpdateOutcomeReason> = {
  runningInstancesCheckFailed: 'running_instances',
  automaticInstallCheckpointFailed: 'checkpoint_failed',
  linuxPackageMarkerUnusable: 'marker_unusable'
}

export type TeamRestartOptions = {
  scope: () => TeamUpdateRestartScope | undefined
  hasWorkingAgents: () => boolean
}

/** The restart a team requires once its version is downloaded: when it is due and what it shows. */
export class RequiredTeamRestart {
  private options: TeamRestartOptions | undefined
  private activeInstallTrigger: UpdateInstallTrigger | null = null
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
        status.current.state === 'downloaded' &&
        !status.current.installing &&
        status.current.version === version &&
        teamRules.requires(version)
          ? (settings.teamPolicy()?.restartDeadlineHours ?? DEFAULT_RESTART_DEADLINE_HOURS)
          : undefined,
      hasWorkingAgents: () => this.options?.hasWorkingAgents() ?? false,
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
    const { status, teamRules, quitTimeInstall } = this.updater
    quitTimeInstall.excludeRequiredDownload(download.version)
    status.send({ ...download, ...teamRules.requiredStatusFields() })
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

  beginInstallAttempt(trigger: UpdateInstallTrigger): void {
    this.activeInstallTrigger = trigger
  }

  settleInstallOutcome(
    outcome: 'install_started' | 'install_failed',
    meta?: {
      trigger?: UpdateInstallTrigger
      reason?: AppUpdateOutcomeReason
      error?: unknown
      packageType?: LinuxPackageType
    }
  ): void {
    const trigger = this.activeInstallTrigger ?? meta?.trigger
    if (!trigger) {
      return
    }
    this.activeInstallTrigger = null
    trackUpdaterOutcome({
      outcome,
      reason:
        outcome === 'install_failed'
          ? (meta?.reason ?? classifyUpdaterInstallFailure(meta?.error))
          : undefined,
      trigger: trigger === 'team-policy' ? 'team_policy' : trigger,
      packageType: meta?.packageType
    })
  }

  /** Force repeated failures through the preload abort relay or identical retries leave the renderer stuck at its restart checkpoint. */
  sendInstallFailure(failure: UpdateStatus, terminal = true): void {
    if (terminal && failure.state === 'error') {
      const b = failure.installBlock?.reason
      const reason =
        b === 'running-instances'
          ? 'running_instances'
          : (b ?? INSTALL_CODES[failure.messageCode ?? ''])
      this.settleInstallOutcome('install_failed', {
        reason,
        packageType: reason === 'marker_unusable' ? 'unusable' : undefined
      })
    }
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
