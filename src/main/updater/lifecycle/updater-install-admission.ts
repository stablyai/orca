import {
  isMacInstallRequested,
  isWaitingForMacInstallerReadiness
} from '../mac-install/updater-mac-install'
import type { InstallReadiness } from '../../../shared/updater/update-status-types'
import { isMacStagingStillRunning } from '../../../shared/updater/update-staging-status'
import { UpdaterRequiredRestart } from './updater-required-restart'
import { wslMoveInstallHold } from './updater-wsl-move-install-hold'

/** What a restart request may do right now, without side effects. */
export abstract class UpdaterInstallAdmission extends UpdaterRequiredRestart {
  protected isBuildSelectionInProgress(): boolean {
    return this.localBuildSelectionInProgress || this.pinnedBuildSelectionInProgress
  }

  protected isInstallAlreadyAdmitted(): boolean {
    return (
      this.pendingQuitAndInstallTimer !== null ||
      this.quitAndInstallInProgress ||
      isMacInstallRequested()
    )
  }

  /** Previews a manual restart without holding, aborting, or publishing status. */
  getInstallReadiness(expectedVersion?: string): InstallReadiness {
    if (this.isBuildSelectionInProgress() || this.isInstallAlreadyAdmitted()) {
      return { ok: false, reason: 'busy' }
    }
    const version = this.getPendingInstallVersion()
    if (
      !this.isManualInstallOfferReady() ||
      (expectedVersion !== undefined && version !== expectedVersion)
    ) {
      return { ok: false, reason: 'version-mismatch' }
    }
    if (!this.allowsCurrentTeamUpdate(version)) {
      return { ok: false, reason: 'team-policy' }
    }
    if (this.selfInstallablePackageType() === null) {
      return { ok: false, reason: 'unsupported-install' }
    }
    return wslMoveInstallHold() ? { ok: false, reason: 'wsl-move-hold' } : { ok: true }
  }

  /** A downloaded offer, an install retry, or a macOS install still staging; never a re-offered download. */
  protected isManualInstallOfferReady(): boolean {
    const status = this.currentStatus
    const installable = this.hasInstallableDownloadedVersion()
    return (
      installable &&
      (status.state === 'downloaded' ||
        (status.state === 'error' && status.retryAction === 'install') ||
        isWaitingForMacInstallerReadiness(status, installable) ||
        (process.platform === 'darwin' && isMacStagingStillRunning(status)))
    )
  }
}
