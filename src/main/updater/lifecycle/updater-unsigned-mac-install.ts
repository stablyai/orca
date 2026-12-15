import { app } from 'electron'
import {
  downloadUnsignedMacUpdate,
  isUnsignedMacSelfUpdateEnabled,
  launchUnsignedMacInstaller,
  type StagedUnsignedMacUpdate
} from '../mac-install/unsigned-mac-self-update'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { releaseSessionsForInstaller } from './updater-installer-session-release'
import { UpdaterInstallAdmission } from './updater-install-admission'

/** Squirrel.Mac rejects ad-hoc signed updates, so interactive unsigned builds swap the bundle themselves. */
export abstract class UpdaterUnsignedMacInstall extends UpdaterInstallAdmission {
  private stagedUnsignedMacUpdate: StagedUnsignedMacUpdate | null = null

  protected usesUnsignedMacSelfUpdate(): boolean {
    return this.updateInstallMode === 'interactive' && isUnsignedMacSelfUpdateEnabled()
  }

  /** True when an unsigned bundle staged for this version took over the install. */
  protected installStagedUnsignedMacUpdate(version: string | null): boolean {
    const staged = this.stagedUnsignedMacUpdate
    if (!staged || staged.version !== version) {
      return false
    }
    void this.installUnsignedMacUpdate(staged)
    return true
  }

  protected async downloadUnsignedMacUpdate(version: string): Promise<void> {
    this.downloadInFlight = true
    this.stagedUnsignedMacUpdate = null
    this.sendStatus({ state: 'downloading', percent: 0, version })
    try {
      this.stagedUnsignedMacUpdate = await downloadUnsignedMacUpdate(version, (percent) =>
        this.sendStatus({ state: 'downloading', percent, version })
      )
      recordUpdaterLifecycle('unsigned_mac_update_staged', { version })
      this.sendStatus({ state: 'downloaded', version, releaseUrl: this.getKnownReleaseUrl() })
    } catch (error) {
      this.sendErrorStatus(error instanceof Error ? error.message : String(error))
    } finally {
      this.downloadInFlight = false
    }
  }

  private async installUnsignedMacUpdate(staged: StagedUnsignedMacUpdate): Promise<void> {
    this.finishActiveUpdateCheckAttempt()
    this.clearBackgroundCheckLaunchPending()
    this.quitAndInstallInProgress = true
    this.quittingForUpdate = true
    this.sendStatus(
      { state: 'downloaded', version: staged.version, installing: true },
      { force: true }
    )
    try {
      await this.runBeforeUpdateQuitCleanup()
      await launchUnsignedMacInstaller(staged)
      recordUpdaterLifecycle('unsigned_mac_update_install_launched', { version: staged.version })
      releaseSessionsForInstaller()
      this.updateInstallCommitted = true
      app.quit()
    } catch (error) {
      this.resetQuitForUpdateState()
      this.sendToMainWindow('updater:quitAndInstallAborted')
      this.sendInstallFailureStatus({
        state: 'error',
        message: this.withInstallFailureCause(
          'Could not restart to install the update. Topo remains open.',
          error
        ),
        version: staged.version
      })
    }
  }
}
