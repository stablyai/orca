import type { WslMoveResult } from '../../../../shared/wsl-move/wsl-move-driver-types'
import type { WslMoveDriverDeps, WslMoveTerminalScope } from './wsl-move-driver-ports'

/** Read right before the pause; the returned check names the workspaces whose terminals ended since. */
export function watchWslMovePutToSleep(
  deps: Pick<WslMoveDriverDeps, 'listPanes'>,
  scope: WslMoveTerminalScope
): () => string[] {
  const sessionsOf = (workspaceId: string): string[] =>
    deps.listPanes({ ...scope, workspaceIds: [workspaceId] }).map((pane) => pane.sessionId)
  const before = scope.workspaceIds.map((id) => ({ id, sessions: sessionsOf(id) }))
  return () =>
    before.flatMap(({ id, sessions }) => {
      const live = new Set(sessionsOf(id))
      return sessions.some((session) => !live.has(session)) ? [id] : []
    })
}

/** A refused move leaves what it paused asleep, and nothing else tells the user. */
export function withWslMovePutToSleep(
  result: WslMoveResult,
  putToSleep: () => string[]
): WslMoveResult {
  if (result.outcome !== 'refused') {
    return result
  }
  const workspaceIds = putToSleep()
  return workspaceIds.length > 0 ? { ...result, putToSleepWorkspaceIds: workspaceIds } : result
}
