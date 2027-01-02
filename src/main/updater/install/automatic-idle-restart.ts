import type { AvailableUpdate } from '../lifecycle/available-update'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  AUTO_RESTART_IDLE_RETRY_INITIAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS
} from '../lifecycle/updater-state'
import type { UpdateFeed } from '../releases/update-feed'
import type { InstallHandoff } from './install-handoff'
import type { InstallRequests } from './install-requests'
import type { QuitTimeInstall } from './quit-time-install'
import { isWindowsProtectedInstallDirectory } from './windows-protected-install-dir'

/** Coordinates opt-in automatic restarts when nothing would be interrupted, with backing-off retries when busy. */
export class AutomaticIdleRestart {
  private generation = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private targetVersion: string | null = null
  private retryAttempts = 0

  constructor(
    private readonly updater: {
      settings: Pick<UpdaterSettings, 'isAutoRestartWhenIdleEnabled'>
      feed: Pick<UpdateFeed, 'isRoutine'>
      available: Pick<AvailableUpdate, 'isInstallable' | 'isRoutineOffer' | 'version'>
      status: UpdateStatusPublisher
      teamRules: Pick<TeamUpdateRules, 'allows' | 'requires'>
      quitTimeInstall: Pick<QuitTimeInstall, 'isSupported'>
      handoff: Pick<InstallHandoff, 'cancelPendingRequest' | 'isAdmitted' | 'isInProgress'>
      requestInstall: (isCurrent: () => boolean) => ReturnType<InstallRequests['request']>
    }
  ) {}

  onDownloaded(version: string): void {
    if (!this.canStart(version)) {
      return
    }
    this.startAttempt(version, true)
  }

  syncFromSettings(): void {
    const { settings, status, handoff } = this.updater
    if (!settings.isAutoRestartWhenIdleEnabled()) {
      this.cancel({ clearHeldStatus: true })
      return
    }
    if (status.current.state !== 'downloaded' || status.current.installing) {
      return
    }
    const { version } = status.current
    if (!this.canStart(version)) {
      this.cancel({ clearHeldStatus: true })
      return
    }
    if (this.targetVersion === version && (this.retryTimer !== null || handoff.isAdmitted)) {
      return
    }
    this.startAttempt(version, true)
  }

  retryIfHeld(): void {
    const { status, handoff } = this.updater
    if (status.current.state !== 'downloaded' || status.current.installing || handoff.isAdmitted) {
      return
    }
    const { version } = status.current
    if (!this.canStart(version)) {
      return
    }
    this.startAttempt(version, this.targetVersion !== version)
  }

  onHeld(version: string): void {
    if (this.updater.handoff.isAdmitted || !this.canStart(version)) {
      return
    }
    if (this.targetVersion !== version) {
      this.targetVersion = version
      this.retryAttempts = 0
    }
    this.scheduleRetry(version, this.generation)
  }

  onCancelled(version: string): void {
    if (!this.canStart(version)) {
      return
    }
    this.startAttempt(version, true)
  }

  /** Clears automatic retry timers and queued requests without aborting an in-progress install. */
  yieldToNonAutomaticRequest(): void {
    this.clearTimer()
    if (this.updater.handoff.isInProgress) {
      return
    }
    this.generation += 1
    this.targetVersion = null
    this.retryAttempts = 0
    this.updater.handoff.cancelPendingRequest('automatic')
  }

  cancel(options?: { clearHeldStatus?: boolean }): void {
    this.generation += 1
    this.clearTimer()
    this.targetVersion = null
    this.retryAttempts = 0
    this.updater.handoff.cancelPendingRequest('automatic')
    if (options?.clearHeldStatus === false) {
      return
    }
    const { status } = this.updater
    if (
      status.current.state === 'downloaded' &&
      status.current.automaticInstallHeld &&
      !status.current.installing &&
      !status.current.requiredByTeam
    ) {
      const { automaticInstallHeld: _, ...plainDownloaded } = status.current
      status.send(plainDownloaded)
    }
  }

  private canProceed(version: string): boolean {
    const { settings, feed, available, teamRules, quitTimeInstall } = this.updater
    return (
      settings.isAutoRestartWhenIdleEnabled() &&
      quitTimeInstall.isSupported &&
      !(process.platform === 'win32' && isWindowsProtectedInstallDirectory(process.execPath)) &&
      available.isInstallable() &&
      available.version === version &&
      available.isRoutineOffer &&
      feed.isRoutine &&
      !teamRules.requires(version) &&
      teamRules.allows(version)
    )
  }

  private canStart(version: string): boolean {
    const { status } = this.updater
    return (
      status.current.state === 'downloaded' &&
      !status.current.installing &&
      status.current.version === version &&
      this.canProceed(version)
    )
  }

  private isCurrent(generation: number, version: string): boolean {
    return (
      this.generation === generation && this.targetVersion === version && this.canProceed(version)
    )
  }

  private startAttempt(version: string, resetBackoff: boolean): void {
    if (this.updater.handoff.isAdmitted) {
      return
    }
    this.clearTimer()
    this.generation += 1
    const generation = this.generation
    this.targetVersion = version
    if (resetBackoff) {
      this.retryAttempts = 0
    }
    const admission = this.updater.requestInstall(() => this.isCurrent(generation, version))
    if (!admission.accepted) {
      if (admission.reason === 'busy') {
        this.scheduleRetry(version, generation)
      } else if (this.generation === generation) {
        this.targetVersion = null
        this.retryAttempts = 0
      }
    }
  }

  private scheduleRetry(version: string, generation: number): void {
    if (this.generation !== generation || !this.canStart(version)) {
      return
    }
    this.clearTimer()
    const delayMs = Math.min(
      AUTO_RESTART_IDLE_RETRY_INITIAL_MS * 2 ** this.retryAttempts,
      AUTO_UPDATE_RETRY_INTERVAL_MS
    )
    this.retryAttempts += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      if (this.generation !== generation || !this.canStart(version)) {
        return
      }
      this.startAttempt(version, false)
    }, delayMs)
    this.retryTimer.unref?.()
  }

  private clearTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
  }
}
