import type { InstallReadiness, QuitAndInstallAdmission } from '#shared/updater/update-status-types'
import type { UpdateCheckRun } from '../checks/update-check-run'
import type { AvailableUpdate } from '../lifecycle/available-update'
import type { TeamUpdateRules } from '../lifecycle/team-update-rules'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import { isLocalWindowInstall, type UpdateInstallTrigger } from '../lifecycle/updater-state'
import { chatMoveInstallHeld } from '../lifecycle/chat-move-install-hold'
import { wslMoveInstallHold } from '../lifecycle/updater-wsl-move-install-hold'
import {
  getLinuxPackageType,
  type LinuxPackageType
} from '../linux-package/linux-update-package-type'
import {
  deferMacQuitUntilInstallerReady,
  dropWaitingMacQuit,
  isWaitingForMacInstallerReadiness,
  setMacInstallPreflightInProgress
} from '../mac-install/updater-mac-install'
import type { UpdateFeed } from '../releases/update-feed'
import type { InstallHandoff } from './install-handoff'
import type { InstallPreparation } from './install-preparation'
import type { QuitTimeInstall } from './quit-time-install'
import type { RequiredTeamRestart } from './required-team-restart'
import type { UpdateInstaller } from './update-installer'

/** Answers every request to restart into an update, and starts the ones it admits. */
export class InstallRequests {
  constructor(
    private readonly updater: {
      settings: Pick<UpdaterSettings, 'installMode'>
      feed: Pick<UpdateFeed, 'isSelectingBuild'>
      available: Pick<AvailableUpdate, 'isInstallable'>
      check: Pick<UpdateCheckRun, 'stop'>
      status: UpdateStatusPublisher
      teamRules: TeamUpdateRules
      handoff: InstallHandoff
      preparation: Pick<InstallPreparation, 'deferUnsupervisedServe'>
      quitTimeInstall: Pick<QuitTimeInstall, 'isMacStagingDeferred'>
      requiredRestart: Pick<RequiredTeamRestart, 'recordAttempt'>
      installer: Pick<UpdateInstaller, 'run' | 'promoteInFlightAutomatic'>
      onNonAutomaticRequest?: () => void
    }
  ) {}

  request(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): QuitAndInstallAdmission {
    const { feed, available, check, status, teamRules, handoff, preparation, quitTimeInstall } =
      this.updater
    if (feed.isSelectingBuild || (isLocalWindowInstall(trigger) && chatMoveInstallHeld())) {
      return { accepted: false, reason: 'busy' }
    }
    if (trigger !== 'automatic') {
      this.updater.onNonAutomaticRequest?.()
    }
    // The earlier admitted install owns the restart; refusing would abort its renderer preparation.
    if (handoff.isAdmitted) {
      if (trigger !== 'automatic') {
        this.updater.installer.promoteInFlightAutomatic(trigger, isCurrentTeamRestart)
      }
      if (isLocalWindowInstall(trigger)) {
        dropWaitingMacQuit()
      }
      return { accepted: true, deferred: true }
    }
    // A background check can turn a downloaded offer back into `available` or clear it entirely.
    if (isLocalWindowInstall(trigger) && !this.isManualOfferReady()) {
      return { accepted: false, reason: 'version-mismatch' }
    }

    const version = status.pendingInstallVersion()
    if (teamRules.hold(version)) {
      status.notifyWindow('updater:quitAndInstallAborted')
      return { accepted: false, reason: 'team-policy' }
    }
    if (preparation.deferUnsupervisedServe('install', version)) {
      return { accepted: false, reason: 'unsupported-install' }
    }
    // A queued check must not repoint the feed while native staging or installation is pending.
    check.stop()
    if (
      !quitTimeInstall.isMacStagingDeferred() &&
      deferMacQuitUntilInstallerReady(
        status.current,
        available.isInstallable(),
        () => status.pendingInstallVersion(),
        (waiting) => status.send(waiting)
      )
    ) {
      return { accepted: true, deferred: true }
    }

    if (process.platform === 'darwin') {
      setMacInstallPreflightInProgress(true)
    }
    handoff.request(() => void this.install(trigger, isCurrentTeamRestart), trigger)
    return { accepted: true }
  }

  async install(
    trigger: UpdateInstallTrigger,
    isCurrentTeamRestart?: () => boolean
  ): Promise<void> {
    const { status, teamRules, handoff, installer, requiredRestart } = this.updater
    const version = status.pendingInstallVersion()
    if (isCurrentTeamRestart && !isCurrentTeamRestart()) {
      handoff.abandonRequest()
      return
    }
    if (trigger === 'team-policy' || teamRules.requires(version)) {
      const recordSaved = await requiredRestart.recordAttempt(version, trigger === 'team-policy')
      if (!recordSaved) {
        handoff.abandonRequest()
        return
      }
    }
    await installer.run(trigger, isCurrentTeamRestart)
  }

  /** Previews a manual restart without holding, aborting, or publishing status. */
  getInstallReadiness(expectedVersion?: string): InstallReadiness {
    const { feed, status, teamRules, handoff } = this.updater
    if (feed.isSelectingBuild || handoff.isAdmitted || chatMoveInstallHeld()) {
      return { ok: false, reason: 'busy' }
    }
    const version = status.pendingInstallVersion()
    if (
      !this.isManualOfferReady() ||
      (expectedVersion !== undefined && version !== expectedVersion)
    ) {
      return { ok: false, reason: 'version-mismatch' }
    }
    if (!teamRules.allows(version)) {
      return { ok: false, reason: 'team-policy' }
    }
    if (this.selfInstallablePackageType() === null) {
      return { ok: false, reason: 'unsupported-install' }
    }
    return wslMoveInstallHold() ? { ok: false, reason: 'wsl-move-hold' } : { ok: true }
  }

  /** A downloaded offer, an install retry, or a macOS install still staging; never a re-offered download. */
  private isManualOfferReady(): boolean {
    const { available, status } = this.updater
    const { current } = status
    const installable = available.isInstallable()
    return (
      installable &&
      (current.state === 'downloaded' ||
        (current.state === 'error' && current.retryAction === 'install') ||
        isWaitingForMacInstallerReadiness(current, installable))
    )
  }

  /** The package marker, or null when this process can't install updates itself
   * (distro package, unknown marker, or an unsupervised serve). */
  selfInstallablePackageType(): LinuxPackageType | null {
    const linuxPackageType = getLinuxPackageType()
    return this.updater.settings.installMode === 'unsupported-headless-serve' ||
      linuxPackageType === 'deb' ||
      linuxPackageType === 'rpm' ||
      linuxPackageType === 'unusable'
      ? null
      : linuxPackageType
  }
}
