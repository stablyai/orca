import { homedir } from 'node:os'
import { getMacUpdateRunningInstances } from './macos-update-running-instances'
import { setMacInstallPreflightInProgress } from './updater-mac-install'
import { macCoordinationRoot } from '../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import {
  recoverMacBrowserSidecars,
  describeMacUpdateBlockers
} from './mac-browser-sidecar-recovery'
import {
  parkServeSupervisorsForInstall,
  serveInstallRefusalMessage
} from '../lifecycle/serve-supervisor-install-park'
import { UpdaterPackageRecovery } from '../linux-package/updater-package-recovery'

export abstract class UpdaterMacInstallPreflight extends UpdaterPackageRecovery {
  protected async preflightMacInstall(pendingVersion: string): Promise<boolean> {
    if (process.platform !== 'darwin') {
      return true
    }
    setMacInstallPreflightInProgress(true)
    let blockers: number[]
    try {
      blockers = await getMacUpdateRunningInstances()
      blockers = await recoverMacBrowserSidecars(process.execPath, blockers)
    } catch {
      this.resetQuitForUpdateState()
      this.sendToMainWindow('updater:quitAndInstallAborted')
      this.sendInstallFailureStatus({
        state: 'error',
        version: pendingVersion,
        retryAction: 'install',
        message:
          'Could not check for other running Kairo instances. Kairo remains open. Try again. If the check keeps failing, close the other Kairo instances and background kairo serve servers, then quit Kairo to let the update install on exit. Reopen Kairo afterwards.'
      })
      recordUpdaterLifecycle('macos_running_instances_check_failed')
      return false
    }
    // The desktop parks even with no blockers so its commit also holds helpers started later.
    // A supervised serve is itself its supervisor's child, which a blocker-free park would stop.
    const park =
      blockers.length > 0 || this.updateInstallMode === 'interactive'
        ? await parkServeSupervisorsForInstall(process.execPath, blockers, {
            macUserDataRoot: macCoordinationRoot(homedir()),
            listBlockers: () => getMacUpdateRunningInstances()
          })
        : null
    // Registered serve supervisors can park their servers; other blockers remain refused.
    // Only a bundle that cannot be resolved refuses with no pids, and then nothing can block it.
    if (park?.kind === 'refused' && park.pids.length > 0) {
      const instances = await describeMacUpdateBlockers(process.execPath, park.pids)
      this.resetQuitForUpdateState()
      this.sendToMainWindow('updater:quitAndInstallAborted')
      this.sendInstallFailureStatus({
        state: 'error',
        version: pendingVersion,
        retryAction: 'install',
        message: serveInstallRefusalMessage(park),
        installBlock: {
          reason: park.reason === 'unregistered' ? 'running-instances' : park.reason,
          instances
        }
      })
      recordUpdaterLifecycle('macos_install_blocked_by_running_instances', {
        pids: park.pids.slice(0, 10).join(', '),
        count: park.pids.length,
        reason: park.reason
      })
      return false
    }

    return true
  }
}
