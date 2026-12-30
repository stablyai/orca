/**
 * Runs Orca's move and notes whether it went on to sleep the user's terminals: only such a move
 * spends one of Orca's attempts (a host or gate that refused before anything slept backs off
 * apart). The mark is the sleep call itself, so a refusal after it (an automation that started
 * since the gate, a fence that failed) counts, and one before it (the gate, panes that changed)
 * does not.
 */
import type { WslMoveResult } from '../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveDriverDeps } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import type { WslMoveStartResult } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-orchestrator-ports'

/** The failure a run that threw after its sleep reads as: a failed attempt like any other. */
const THREW = 'threw-after-pause'

type Sleeps = { quiesce: Pick<WslMoveDriverDeps['quiesce'], 'sleepWorkspaces'> }

export async function runWslMoveNotingPause<D extends Sleeps>(
  deps: D,
  run: (deps: D) => Promise<WslMoveResult>
): Promise<WslMoveStartResult> {
  let paused = false
  let result: WslMoveResult
  try {
    result = await run({
      ...deps,
      quiesce: {
        ...deps.quiesce,
        sleepWorkspaces: (workspaceIds, pausedIds) => {
          // Marked before the call, so a sleep that throws midway still counts.
          paused = true
          return deps.quiesce.sleepWorkspaces(workspaceIds, pausedIds)
        }
      }
    })
  } catch (error) {
    if (!paused) {
      throw error
    }
    // The run's own telemetry has the throw; what counts here is that it came after the sleep.
    console.warn("[wsl-move] Orca's move failed after pausing terminals:", error)
    return { outcome: 'refused', code: 'wsl_move_pause_failed', detail: THREW, paused: true }
  }
  return paused ? { ...result, paused: true } : result
}
