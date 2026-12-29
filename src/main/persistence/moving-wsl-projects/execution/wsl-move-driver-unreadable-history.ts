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
import { exportPlannedWslMove, refusal } from './wsl-move-driver-plan-export'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'

type ExportArgs = Parameters<typeof exportPlannedWslMove>[1]

/** Before anything is paused: a history found damaged after the pause refuses the whole move. */
export async function exportWslMoveWithReadableHistory(
  deps: Parameters<typeof exportPlannedWslMove>[0] & Parameters<typeof unreadableSleptHistory>[0],
  args: ExportArgs
): Promise<{ plan: WslMovePlan; exported: WslMoveManifestExport } | WslMoveRefusal> {
  const ready = await exportPlannedWslMove(deps, args)
  if ('outcome' in ready) {
    return ready
  }
  const problems = await unreadableSleptHistory(
    deps,
    args.request,
    args.migrationId,
    ready.exported.workspaceIds
  )
  if (problems.length === 0) {
    return ready
  }
  const byProject = new Map<string, WslMoveSleptHistoryProblem[]>()
  for (const problem of problems) {
    const project = projectKeyOf(problem)
    if (!project) {
      return refusal('wsl_move_export_incomplete', {
        exportReason: problem.exportReason,
        reasons: problems.map(({ text }) => text)
      })
    }
    byProject.set(project, [...(byProject.get(project) ?? []), problem])
  }
  return exportPlannedWslMove(
    { ...deps, exportManifest: blockingProjects(deps.exportManifest, byProject) },
    args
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
