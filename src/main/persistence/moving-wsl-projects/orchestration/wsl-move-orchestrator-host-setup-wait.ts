/** The wait after a distro's host could not be set up: timed, and over as soon as the host is up. */
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { withWslMoveOrchestratorState } from './wsl-move-orchestrator-record-state'

/** `hostSetup` tells this wait from a move the connected host refused, which keeps its delay. */
export function hostSetupWait(
  failed: { setupFailed: string },
  apply: (refused: WslMoveRefusal) => WslMoveOrchestratorRecord
): { refused: WslMoveRefusal; waits: WslMoveOrchestratorRecord } {
  const refused: WslMoveRefusal = {
    outcome: 'refused',
    code: 'wsl_move_host_unavailable',
    message: failed.setupFailed
  }
  const next = apply(refused)
  const { state } = next
  return {
    refused,
    waits: state.kind === 'backoff' ? { ...next, state: { ...state, hostSetup: true } } : next
  }
}

/** Only its own timer, or a window showing the project again by itself, leaves the wait running. */
export function endsHostSetupWait(trigger: WslMoveOrchestratorTrigger): boolean {
  return trigger !== 'timer' && trigger !== 'project-restored'
}

export function withHostSetupWaitEnded(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  return record.state.kind === 'backoff' && record.state.hostSetup
    ? withWslMoveOrchestratorState(record, { kind: 'pending' }, now)
    : record
}
