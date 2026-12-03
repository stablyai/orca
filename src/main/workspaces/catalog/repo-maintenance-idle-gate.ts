import { powerMonitor } from 'electron'
import {
  disposeLocalRepoRefMaintenance,
  postponeRepoRefMaintenance,
  setRepoMaintenanceActivityProbe
} from '../../git/refs/maintenance/local-repo-ref-maintenance'
import { hasWorktreeRemovalsInFlight } from '../../ipc/worktrees/worktree-ipc-context'
import { hasPendingWorktreeCreatePreparations } from '../creation/preparation/worktree-create-preparation'
import { hasPendingWorktreeRemovals } from '../removal/worktree-removal-table'

// pack-refs shares a ref lock with worktree deletion; defer while user work is active.
export type RepoMaintenanceIdleInputs = {
  isQuitting: () => boolean
  getWorkingAgentCount: () => number
}

export function installRepoMaintenanceIdleGate(
  inputs: RepoMaintenanceIdleInputs
): () => Promise<void> {
  // Allow multi-pack-index writes while agents work (still gated on quit, battery, and worktree mutations) so continuous sessions do not starve MIDX.
  const isPackIndexBusy = (): boolean =>
    inputs.isQuitting() ||
    hasPendingWorktreeCreatePreparations() ||
    hasWorktreeRemovalsInFlight() ||
    hasPendingWorktreeRemovals() ||
    isOnBatteryPower()
  setRepoMaintenanceActivityProbe(
    () => isPackIndexBusy() || inputs.getWorkingAgentCount() > 0,
    isPackIndexBusy
  )
  // Postpone future packs; killing one in flight can strand a ref lock.
  const onBattery = (): void => {
    postponeRepoRefMaintenance()
  }
  powerMonitor.on('on-battery', onBattery)
  return () => {
    powerMonitor.off('on-battery', onBattery)
    // Stop armed timers before removing the activity probe.
    const stopped = disposeLocalRepoRefMaintenance()
    setRepoMaintenanceActivityProbe(null)
    return stopped
  }
}

function isOnBatteryPower(): boolean {
  try {
    return powerMonitor.isOnBatteryPower()
  } catch {
    // An unavailable power API is not evidence of battery use.
    return false
  }
}
