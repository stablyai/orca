/** Exports a planned move, leaving out only the projects with a pane whose history can't move. */
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import { wslMoveRowKey } from '../cutover-recovery/wsl-move-retained-source'
import type { WslMoveManifestExport } from '../manifest-scope/wsl-move-manifest-export'
import { wslMoveProjectRefForWorkspace } from '../quiescence/wsl-move-scope-guard'
import {
  unreadableSleptHistory,
  type WslMoveSleptHistoryProblem
} from '../terminal-state/wsl-move-slept-scrollback'
import type { WslMovePlan } from '../manifest-scope/wsl-move-delta-plan'
import { exportFittingWslMove } from './wsl-move-driver-fitting-export'
import { refusal } from './wsl-move-driver-plan-export'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

type ExportDeps = Parameters<typeof exportFittingWslMove>[0]

/** Before anything is paused: a history found damaged after the pause refuses the whole move. */
export async function exportWslMoveWithReadableHistory(
  deps: ExportDeps & Parameters<typeof unreadableSleptHistory>[0],
  args: Parameters<typeof exportFittingWslMove>[1]
): Promise<{ plan: WslMovePlan; exported: WslMoveManifestExport } | WslMoveRefusal> {
  const byProject = new Map<string, WslMoveSleptHistoryProblem[]>()
  const checked = new Set<string>()
  const exportManifest = blockingProjects(deps.exportManifest, byProject)
  // Ends: another round needs a project blocked that moved in the last one, and none is unblocked.
  while (true) {
    const ready = await exportFittingWslMove({ ...deps, exportManifest }, args)
    if ('outcome' in ready) {
      return ready
    }
    // Leaving a project out can let in one that clashed with it, not checked yet.
    const added = ready.exported.workspaceIds.filter((id) => !checked.has(id))
    const problems =
      added.length > 0
        ? await unreadableSleptHistory(deps, args.request, args.migrationId, added)
        : []
    if (problems.length === 0) {
      // Blocked since the preview: the user is shown it staying before anything moves. Only the last
      // round tells: an earlier one may leave out a project a damaged history then lets in.
      return leavesOutShownMoving(args, ready.plan) ? refusal('wsl_move_scope_changed') : ready
    }
    added.forEach((id) => checked.add(id))
    const blockedBefore = byProject.size
    for (const problem of problems) {
      const project = projectKeyOf(problem)
      if (project) {
        byProject.set(project, [...(byProject.get(project) ?? []), problem])
      }
    }
    if (byProject.size === blockedBefore || problems.some((problem) => !projectKeyOf(problem))) {
      return refusal('wsl_move_export_incomplete', {
        exportReason: problems[0].exportReason,
        reasons: problems.map(({ text }) => text)
      })
    }
  }
}

function leavesOutShownMoving(
  { plan, request: { previewMoving } }: Parameters<typeof exportFittingWslMove>[1],
  moving: WslMovePlan
): boolean {
  const leftOut = (planned: string[], kept: string[], shown: string[] = []): boolean =>
    planned.some((id) => shown.includes(id) && !kept.includes(id))
  return (
    leftOut(plan.repoIds, moving.repoIds, previewMoving?.repoIds) ||
    leftOut(plan.folderWorkspaceIds, moving.folderWorkspaceIds, previewMoving?.folderWorkspaceIds)
  )
}

function projectKeyOf({ workspaceId }: WslMoveSleptHistoryProblem): string | null {
  const ref = workspaceId ? wslMoveProjectRefForWorkspace(workspaceId) : null
  if (!ref) {
    return null
  }
  return 'repoId' in ref
    ? wslMoveRowKey({ kind: 'repo', id: ref.repoId })
    : wslMoveRowKey({ kind: 'folder', id: ref.folderWorkspaceId })
}

function blockingProjects(
  exportManifest: WslMoveDriverDeps['exportManifest'],
  byProject: ReadonlyMap<string, readonly WslMoveSleptHistoryProblem[]>
): WslMoveDriverDeps['exportManifest'] {
  return (request) => {
    const exported = exportManifest(request)
    const problems = [
      ...request.repoIds.map((id) => wslMoveRowKey({ kind: 'repo', id })),
      ...request.folderWorkspaceIds.map((id) => wslMoveRowKey({ kind: 'folder', id }))
    ].flatMap((key) => byProject.get(key) ?? [])
    return problems.length === 0
      ? exported
      : {
          ...exported,
          blockers: [...exported.blockers, ...problems.map(({ text }) => text)],
          blockedBy: exported.blockedBy ?? problems[0].exportReason
        }
  }
}
