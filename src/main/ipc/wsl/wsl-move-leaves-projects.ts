import type {
  WslMovePreview,
  WslMoveResult,
  WslMoveRowRef
} from '#shared/wsl-move/wsl-move-driver-types'
import { wslMoveRefsOf } from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-untaken-projects'
import { wslBridgeProjectsLeft } from '../../wsl/host-lifecycle/setup-failures/wsl-host-setup-failures'

/**
 * Whether a project is still on the bridge besides those this check would move and those it, or this
 * move, says can't move: these get their own hold. The one answer for all that ends a hold, a count
 * of failed tries or a stop.
 */
export function wslMoveLeavesProjects(
  distro: string,
  result: WslMovePreview | WslMoveResult
): boolean {
  if ('later' in result && result.later?.length) {
    return true
  }
  const refused = 'refused' in result ? (result.refused ?? []) : []
  return wslBridgeProjectsLeft(distro, [
    ...(result.outcome === 'ready' ? wslMoveRefsOf(result) : []),
    ...refused.map(({ kind, id }): WslMoveRowRef => ({
      kind: kind === 'repo' ? 'repo' : 'folder',
      id
    })),
    ...('heldByHost' in result ? (result.heldByHost ?? []) : [])
  ])
}
