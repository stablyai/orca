/** Exports a planned move; one that is too large is tried once more without its vanished workspaces. */
import { wslMovePlannedDriveWorkspaces } from '../manifest-scope/wsl-move-drive-workspaces'
import { withVanishedWslMoveWorkspacesStaying } from '../manifest-scope/wsl-move-vanished-workspaces'
import { exportPlannedWslMove } from './wsl-move-driver-plan-export'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

export async function exportFittingWslMove(
  deps: Parameters<typeof exportPlannedWslMove>[0] &
    Pick<WslMoveDriverDeps, 'driveWorkspaces' | 'workspacesThatMustTravel' | 'foldersPresent'>,
  args: Parameters<typeof exportPlannedWslMove>[1]
): ReturnType<typeof exportPlannedWslMove> {
  const whole = await exportPlannedWslMove(deps, args)
  if (!('outcome' in whole) || whole.code !== 'wsl_move_manifest_too_large') {
    return whole
  }
  const { plan, host } = args
  const driveWorkspaces = await withVanishedWslMoveWorkspacesStaying(
    deps,
    plan,
    host,
    args.driveWorkspaces
  )
  return driveWorkspaces
    ? exportPlannedWslMove(deps, {
        ...args,
        driveWorkspaces,
        plan: { ...plan, ...wslMovePlannedDriveWorkspaces(driveWorkspaces, plan.repoIds) }
      })
    : whole
}
