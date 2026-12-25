import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { WslMovePauseCutShortError } from '../quiescence/wsl-move-terminals-stopped'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

/** Notes the workspaces whose terminals the run's pauses end, a pause that then fails included. */
export function notingWslMovePutToSleep(deps: WslMoveDriverDeps): {
  deps: WslMoveDriverDeps
  putToSleep: ReadonlySet<string>
} {
  const putToSleep = new Set<string>()
  const note = (ids: readonly string[] = []): void => ids.forEach((id) => putToSleep.add(id))
  return {
    putToSleep,
    deps: {
      ...deps,
      quiesce: {
        ...deps.quiesce,
        sleepWorkspaces: async (workspaceIds, pausedIds) => {
          try {
            const slept = await deps.quiesce.sleepWorkspaces(workspaceIds, pausedIds)
            note(slept.terminalsStoppedIn)
            return slept
          } catch (error) {
            if (error instanceof WslMovePauseCutShortError) {
              note(error.terminalsStoppedIn)
            }
            throw error
          }
        }
      }
    }
  }
}

/** A refused move leaves what it paused asleep, and nothing else tells the user. */
export function withWslMovePutToSleep(
  result: WslMoveResult,
  putToSleep: ReadonlySet<string>
): WslMoveResult {
  return result.outcome === 'refused' && putToSleep.size > 0
    ? { ...result, putToSleepWorkspaceIds: [...putToSleep] }
    : result
}
