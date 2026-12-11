/**
 * R38: the moved projects a replaced distro's host could not re-take, as the record keeps them.
 * The user's Remove (no folder) and Add on host (folder there) outlive a later Move's recompute.
 */
import type {
  WslMoveNewDistroProject,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'

export const wslMoveNewDistroProjectKey = (project: Pick<WslMoveNewDistroProject, 'kind' | 'id'>) =>
  `${project.kind}:${project.id}`

/** The projects a Move left, in place of those named before; the user's removals and adds stay. */
export function withWslMoveNewDistroProjects(
  record: WslMoveOrchestratorRecord,
  left: readonly WslMoveNewDistroProject[]
): WslMoveOrchestratorRecord {
  const { newDistroProjects: previous, ...rest } = record
  const before = new Map(
    (previous?.projects ?? []).map((project) => [wslMoveNewDistroProjectKey(project), project])
  )
  const projects = left.map((project): WslMoveNewDistroProject => {
    const earlier = before.get(wslMoveNewDistroProjectKey(project))
    return {
      ...project,
      ...(earlier?.removed ? { removed: true } : {}),
      ...(earlier?.added ? { added: true } : {})
    }
  })
  return projects.length > 0 ? { ...rest, newDistroProjects: { projects } } : rest
}

/** Remove (every missing one) or Add on host (the named present ones); unchanged when nothing is. */
export function applyWslMoveNewDistroProjectsAction(
  record: WslMoveOrchestratorRecord,
  action: 'remove-not-found' | 'added-on-host',
  keys: readonly string[],
  now: number
): WslMoveOrchestratorRecord {
  const projects = record.newDistroProjects?.projects ?? []
  const added = new Set(keys)
  let changed = false
  const next = projects.map((project): WslMoveNewDistroProject => {
    if (action === 'remove-not-found' && project.folder === 'missing' && !project.removed) {
      changed = true
      return { ...project, removed: true }
    }
    if (
      action === 'added-on-host' &&
      project.folder === 'present' &&
      !project.added &&
      added.has(wslMoveNewDistroProjectKey(project))
    ) {
      changed = true
      return { ...project, added: true }
    }
    return project
  })
  return changed ? { ...record, newDistroProjects: { projects: next }, updatedAt: now } : record
}
