/** Whether a user's status-line action counts now, and what a move it starts means. */
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger,
  WslMoveOrchestratorUserAction
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { WslMoveNewHostOffer } from './wsl-move-orchestrator-queued-wakes'

export type WslMoveUserActionReading = {
  ignored: boolean
  startsMove: boolean
  newHost: WslMoveNewHostOffer
}

export function readWslMoveUserAction(
  action: WslMoveOrchestratorUserAction,
  { state }: WslMoveOrchestratorRecord,
  isRecorded: boolean,
  /** What started the distro's running step. */
  busyWith?: WslMoveOrchestratorTrigger
): WslMoveUserActionReading {
  if (action !== 'retry' && action !== 'move-to-new-host') {
    // Records only, so it lands mid-step too. A notice seen for a pruned distro clears nothing.
    const ignored = action === 'notice-seen' && !isRecorded
    return { ignored, startsMove: false, newHost: null }
  }
  const isOffered = state.kind === 'distro-replaced'
  // Orca's own check can't start the distro, so a Retry during it takes over from it.
  const isUnderWay = busyWith === 'user' || (busyWith !== undefined && state.kind === 'moving')
  return {
    ignored: isUnderWay || (action === 'move-to-new-host' && !isOffered),
    startsMove: true,
    newHost: !isOffered ? null : action === 'retry' ? 'shown' : 'taken'
  }
}
