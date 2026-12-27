/** A move the user started that fails keeps the bridge online: Orca may never try that distro itself. */
import type { WslMovePreview, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import { classifyWslMoveOutcome } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-outcome'
import { noteWslUserMoveFailed } from '../../wsl/host-lifecycle/wsl-host-setup-failures'

/** Another move is on it or just finished, or the projects changed meanwhile: a click goes on. */
const GOES_ON: ReadonlySet<string> = new Set([
  'wsl_move_already_in_flight',
  'wsl_move_finished_earlier_move',
  'wsl_move_scope_changed'
])

function failed(result: WslMovePreview | WslMoveResult): boolean {
  const outcome = classifyWslMoveOutcome(result)
  return outcome.next === 'parked'
    ? outcome.reason !== 'not-now' && outcome.reason !== 'finish-pending'
    : outcome.next === 'transient' && !outcome.excused && !GOES_ON.has(outcome.reason)
}

export function notingUserMoveFailed<T extends WslMovePreview | WslMoveResult>(
  distro: string,
  result: T
): T {
  if (failed(result)) {
    void noteWslUserMoveFailed(distro)
  }
  return result
}
