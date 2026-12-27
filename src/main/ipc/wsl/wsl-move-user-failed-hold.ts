/** A move the user started that fails keeps the bridge online: Orca may never try that distro itself. */
import type { WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import { classifyWslMoveOutcome } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import {
  noteWslUserMoveFailed,
  wslHostFailureHolds
} from '../../wsl/host-lifecycle/wsl-host-setup-failures'

/** Refused before anything ran, for a cause that passes or that an update of the host ends. */
const NEVER_HOLDS: ReadonlySet<string> = new Set([
  'wsl_move_already_in_flight',
  'wsl_move_finished_earlier_move',
  'wsl_move_scope_changed',
  'wsl_move_distro_unverified',
  'wsl_move_host_update_required'
])

function failed(result: WslMoveResult): boolean {
  if (result.outcome === 'refused' && result.code === 'wsl_move_host_unavailable') {
    const { hostFailure } = result
    // `distro_unsupported` is what WSL 1 gives; an Add of another unsupported distro holds by itself.
    return (
      hostFailure !== undefined &&
      hostFailure !== 'distro_unsupported' &&
      wslHostFailureHolds(hostFailure)
    )
  }
  const outcome = classifyWslMoveOutcome(result)
  return outcome.next === 'parked'
    ? outcome.reason !== 'not-now' && outcome.reason !== 'finish-pending'
    : outcome.next === 'transient' && !outcome.excused && !NEVER_HOLDS.has(outcome.reason)
}

export function noteUserMoveResult(distro: string, result: WslMoveResult): void {
  if (failed(result)) {
    void noteWslUserMoveFailed(distro)
  }
}
