/**
 * Runs Orca's move and notes whether it went on to pause the user's terminals: only such a move
 * spends one of Orca's attempts (a host that refused before it paused anything backs off apart).
 */
import type { WslMoveResult } from '../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type { WslMoveStartResult } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

/** The pause's own refusals before it slept anything (its gate, or panes that changed). */
function sleptAny(result: WslMoveResult): boolean {
  return !(
    result.outcome === 'refused' &&
    (result.code === 'wsl_move_terminals_blocked' ||
      (result.code === 'wsl_move_pause_failed' && result.detail === 'terminals-changed'))
  )
}

export async function runWslMoveNotingPause<D extends Pick<WslMoveDriverDeps, 'progress'>>(
  deps: D,
  run: (deps: D) => Promise<WslMoveResult>
): Promise<WslMoveStartResult> {
  let paused = false
  const result = await run({
    ...deps,
    progress: (event) => {
      paused ||= event.step === 'pausing-terminals'
      deps.progress(event)
    }
  })
  return paused && sleptAny(result) ? { ...result, paused: true } : result
}
