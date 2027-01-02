import { homedir } from 'node:os'
import { getMacUpdateRunningInstances } from '../mac-install/macos-update-running-instances'
import { setMacInstallPreflightInProgress } from '../mac-install/updater-mac-install'
import { macCoordinationRoot } from '#shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import { updaterCodedMessage } from '#shared/updater/updater-failure-copy'
import {
  recoverMacBrowserSidecars,
  describeMacUpdateBlockers
} from '../mac-install/mac-browser-sidecar-recovery'
import {
  parkServeSupervisorsForInstall,
  serveInstallRefusalMessage
} from '../lifecycle/serve-supervisor-install-park'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import type { UpdateInstallTrigger } from '../lifecycle/updater-state'
import type { InstallHandoff } from './install-handoff'
import type { InstallPreparation } from './install-preparation'
import type { RequiredTeamRestart } from './required-team-restart'

/** Stops or refuses for other Orca processes that run from the macOS bundle about to be replaced. */
export async function preflightMacInstall(
  updater: {
    settings: UpdaterSettings
    status: UpdateStatusPublisher
    handoff: InstallHandoff
    preparation: Pick<InstallPreparation, 'holdAutomaticInstall'>
    requiredRestart: RequiredTeamRestart
  },
  pendingVersion: string,
  trigger: UpdateInstallTrigger | (() => UpdateInstallTrigger)
): Promise<boolean> {
  const { settings, status, handoff, requiredRestart } = updater
  const currentTrigger = (): UpdateInstallTrigger =>
    typeof trigger === 'function' ? trigger() : trigger
  if (process.platform !== 'darwin') {
    return true
  }
  setMacInstallPreflightInProgress(true)
  let blockers: number[]
  try {
    blockers = await getMacUpdateRunningInstances()
    blockers = await recoverMacBrowserSidecars(process.execPath, blockers)
  } catch {
    handoff.reset()
    status.notifyWindow('updater:quitAndInstallAborted')
    if (currentTrigger() === 'automatic') {
      updater.preparation.holdAutomaticInstall(pendingVersion)
    } else {
      requiredRestart.sendInstallFailure({
        state: 'error',
        version: pendingVersion,
        retryAction: 'install',
        ...updaterCodedMessage('runningInstancesCheckFailed')
      })
    }
    recordUpdaterLifecycle('macos_running_instances_check_failed')
    return false
  }
  // The desktop parks even with no blockers so its commit also holds helpers started later.
  // A supervised serve is itself its supervisor's child, which a blocker-free park would stop.
  let activeTrigger = currentTrigger()
  let park =
    blockers.length > 0 || settings.installMode === 'interactive'
      ? await parkServeSupervisorsForInstall(process.execPath, blockers, {
          macUserDataRoot: macCoordinationRoot(homedir()),
          listBlockers: () => getMacUpdateRunningInstances(),
          allowParkSupervisors: activeTrigger !== 'automatic'
        })
      : null
  // A manual or team restart arriving mid-preflight promotes an automatic refusal into a real park attempt.
  if (park?.kind === 'refused' && activeTrigger === 'automatic') {
    const promotedTrigger = currentTrigger()
    if (promotedTrigger !== 'automatic') {
      activeTrigger = promotedTrigger
      park = await parkServeSupervisorsForInstall(process.execPath, blockers, {
        macUserDataRoot: macCoordinationRoot(homedir()),
        listBlockers: () => getMacUpdateRunningInstances(),
        allowParkSupervisors: true
      })
    }
  }
  // Registered serve supervisors can park their servers; other blockers remain refused.
  // Only a bundle that cannot be resolved refuses with no pids, and then nothing can block it.
  if (park?.kind === 'refused' && park.pids.length > 0) {
    const refusalDetails = {
      pids: park.pids.slice(0, 10).join(', '),
      count: park.pids.length,
      reason: park.reason
    }
    if (currentTrigger() === 'automatic') {
      handoff.reset()
      status.notifyWindow('updater:quitAndInstallAborted')
      updater.preparation.holdAutomaticInstall(pendingVersion)
      recordUpdaterLifecycle('macos_install_blocked_by_running_instances', refusalDetails)
      return false
    }
    const instances = await describeMacUpdateBlockers(process.execPath, park.pids)
    handoff.reset()
    status.notifyWindow('updater:quitAndInstallAborted')
    requiredRestart.sendInstallFailure({
      state: 'error',
      version: pendingVersion,
      retryAction: 'install',
      message: serveInstallRefusalMessage(park),
      installBlock: {
        reason: park.reason === 'unregistered' ? 'running-instances' : park.reason,
        instances
      }
    })
    recordUpdaterLifecycle('macos_install_blocked_by_running_instances', refusalDetails)
    return false
  }

  return true
}
