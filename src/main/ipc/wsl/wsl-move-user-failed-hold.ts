/** A move the user started that fails keeps the bridge online: Orca may never try that distro itself. */
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import { classifyWslMoveOutcome } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import { noteWslUserMoveFailed } from '../../wsl/host-lifecycle/wsl-host-setup-failures'

/** A click goes on; a host that can't be reached is judged by its own set-up (`noteWslHostSetupError`). */
const NEVER_HOLDS: ReadonlySet<string> = new Set([
  'wsl_move_already_in_flight',
  'wsl_move_finished_earlier_move',
  'wsl_move_scope_changed',
  'wsl_move_distro_unverified',
  'wsl_move_host_unavailable'
])

function failed(result: WslMovePreview | WslMoveResult): boolean {
  const outcome = classifyWslMoveOutcome(result)
  return outcome.next === 'parked'
    ? outcome.reason !== 'not-now' && outcome.reason !== 'finish-pending'
    : outcome.next === 'transient' && !NEVER_HOLDS.has(outcome.reason)
}

/** `ran`: a started move, so a later check that passes doesn't prove it would get through now. */
export function notingUserMoveFailed<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  result: T,
  ran: boolean
): T {
  if (failed(result)) {
    // An outdated host is refused before anything runs.
    const outdated = result.outcome === 'refused' && result.code === 'wsl_move_host_update_required'
    void noteWslUserMoveFailed(distro, ran && !outdated)
  }
  return result
}
