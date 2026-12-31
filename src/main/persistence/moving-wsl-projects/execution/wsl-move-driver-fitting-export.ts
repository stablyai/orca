/**
 * Exports a planned move. One that is too large is tried without its vanished workspaces, then cut
 * down to projects that fit: the rest are ordinary later moves, so each project still moves once.
 */
import { wslMovePlannedDriveWorkspaces } from '../manifest-scope/wsl-move-drive-workspaces'
import type { WslMovePlan } from '../manifest-scope/wsl-move-delta-plan'
import { withVanishedWslMoveWorkspacesStaying } from '../manifest-scope/wsl-move-vanished-workspaces'
import {
  exportPlannedWslMove,
  nextTurn,
  NoWslMoveProjectExportsError,
  wslMovePlanOfProjects,
  wslMovePlanRefs
} from './wsl-move-driver-plan-export'
import { wslMoveProjectsMovingTogether } from './wsl-move-driver-blocked-projects'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

type ExportDeps = Parameters<typeof exportPlannedWslMove>[0]
type ExportArgs = Parameters<typeof exportPlannedWslMove>[1]
type Exported = Awaited<ReturnType<typeof exportPlannedWslMove>>

// Each terminal the pause puts to sleep can add its saved history: a full part would no longer fit.
const PART_SPARE_BYTES = 32 * 1024

const isTooLarge = (result: Exported): boolean =>
  'outcome' in result && result.code === 'wsl_move_manifest_too_large'

export async function exportFittingWslMove(
  deps: ExportDeps &
    Pick<WslMoveDriverDeps, 'driveWorkspaces' | 'workspacesThatMustTravel' | 'foldersAbsent'>,
  args: ExportArgs
): Promise<Exported> {
  const whole = await exportPlannedWslMove(deps, args)
  if (!isTooLarge(whole)) {
    return whole
  }
  const { plan, host, request } = args
  const driveWorkspaces = await withVanishedWslMoveWorkspacesStaying(
    deps,
    plan,
    host,
    args.driveWorkspaces
  )
  const smaller = driveWorkspaces && {
    ...args,
    driveWorkspaces,
    plan: { ...plan, ...wslMovePlannedDriveWorkspaces(driveWorkspaces, plan.repoIds) }
  }
  const rest = smaller ? await exportPlannedWslMove(deps, smaller) : whole
  // Projects the user ticked are never quietly dropped: the refusal has them untick some.
  return isTooLarge(rest) && !request.repoIds && !request.folderWorkspaceIds
    ? ((await exportFittingPart(deps, smaller ?? args)) ?? rest)
    : rest
}

/** The first projects that fit in one move; null when each is too large, or blocked, by itself. */
async function exportFittingPart(deps: ExportDeps, args: ExportArgs): Promise<Exported | null> {
  const refs = wslMovePlanRefs(args.plan)
  let groups = wslMoveProjectsMovingTogether(refs, deps.crossProjectRows(), { nested: true })
  // How many groups are known not to fit; past the end once one of them is taken out.
  let over = groups.length
  while (groups.length > 0) {
    let fitting = 0
    let part: Exclude<Exported, { outcome: 'refused' }> | null = null
    while (over - fitting > 1) {
      const count = Math.floor((fitting + over) / 2)
      // Each export holds the main thread, so windows get a turn between them.
      await nextTurn()
      const spareBytes = count > 1 ? PART_SPARE_BYTES : 0
      const result = await exportPart(deps, { ...args, spareBytes }, groups.slice(0, count).flat())
      if (result === 'over' || (!result && part)) {
        over = count
        continue
      }
      if (!result) {
        // They take no room, so the ones behind them are tried without them.
        groups = groups.slice(count)
        over = groups.length + 1
        continue
      }
      if ('outcome' in result) {
        return result
      }
      fitting = count
      part = result
    }
    if (part) {
      const taken = new Set(groups.slice(0, fitting).flat())
      return { ...part, plan: { ...part.plan, later: refs.filter((ref) => !taken.has(ref)) } }
    }
    if (over > groups.length) {
      return null
    }
    groups = groups.filter((_, index) => index !== over - 1)
    over = groups.length + 1
  }
  return null
}

/** Null: none of these projects can be exported, which a later move says for each. */
async function exportPart(
  deps: ExportDeps,
  args: ExportArgs,
  refs: ReturnType<typeof wslMovePlanRefs>
): Promise<Exported | 'over' | null> {
  const plan: WslMovePlan = wslMovePlanOfProjects(args, refs)
  try {
    const result = await exportPlannedWslMove(deps, { ...args, plan })
    if (!('outcome' in result) || result.code === 'wsl_move_scope_changed') {
      return result
    }
    return isTooLarge(result) || result.exportReason === 'scrollback_over_limit' ? 'over' : null
  } catch (error) {
    if (error instanceof NoWslMoveProjectExportsError) {
      return null
    }
    throw error
  }
}
