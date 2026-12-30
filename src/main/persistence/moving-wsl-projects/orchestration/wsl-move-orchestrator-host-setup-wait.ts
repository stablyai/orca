/** The wait after a distro's host could not be set up: timed, and over as soon as the host is up. */
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type {
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorTrigger
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import type { WslHostFailureReason } from '#shared/remote-runtime/wsl-hosts/wsl-host-failure-reason'
import type { WslMoveHostReadiness } from './wsl-move-orchestrator-ports'
import { withoutWslMoveFailedTries } from './wsl-move-orchestrator-failing'
import { withWslMoveOrchestratorState } from './wsl-move-orchestrator-record-state'

type WslMoveHostSetupError = { failed: WslHostFailureReason; setupError: string }

export function isHostSetupError(
  readiness: WslMoveHostReadiness
): readiness is WslMoveHostSetupError {
  return typeof readiness === 'object' && readiness.setupError !== undefined
}

/** `hostSetup` tells this wait from a move the connected host refused, which keeps its delay. */
export function hostSetupWait(
  { failing: before }: WslMoveOrchestratorRecord,
  failed: WslMoveHostSetupError,
  apply: (refused: WslMoveRefusal) => WslMoveOrchestratorRecord
): { refused: WslMoveRefusal; waits: WslMoveOrchestratorRecord } {
  const refused: WslMoveRefusal = {
    outcome: 'refused',
    code: 'wsl_move_host_unavailable',
    message: failed.setupError,
    hostFailure: failed.failed
  }
  const applied = apply(refused)
  const { failing } = applied
  const next: WslMoveOrchestratorRecord =
    failing && (!before?.tries || before.hostSetup)
      ? { ...applied, failing: { ...failing, hostSetup: true } }
      : applied
  const { state } = next
  return {
    refused,
    waits: state.kind === 'backoff' ? { ...next, state: { ...state, hostSetup: true } } : next
  }
}

/** A ready host disproves only its failed set-ups; what else failed on it keeps counting. */
export function withHostSetupDisproved(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  return record.failing?.hostSetup ? withoutWslMoveFailedTries(record, now) : record
}

/** Its own timer, Orca's launch check and a window restoring the project leave the wait running. */
export function endsHostSetupWait(trigger: WslMoveOrchestratorTrigger): boolean {
  return trigger !== 'timer' && trigger !== 'project-restored' && trigger !== 'launch-check'
}

export function withHostSetupWaitEnded(
  record: WslMoveOrchestratorRecord,
  now: number
): WslMoveOrchestratorRecord {
  return record.state.kind === 'backoff' && record.state.hostSetup
    ? withWslMoveOrchestratorState(record, { kind: 'pending' }, now)
    : record
}
