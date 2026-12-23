import { getHostSectionCollapseKey } from '../../../../shared/sidebar-list/hosts/host-section-collapse'
import type { Project } from '../../../../shared/project/project-types'
import type { WslMoveRewriteScope } from './wsl-move-rewrite-scope'

export type WslMoveFoldProject = Pick<Project, 'id' | 'sourceRepoIds'>

/** A moved repo's folded project header gains its host copy's key, since each host's copy folds on its own. */
export function addHostProjectGroups(
  groups: string[] | undefined,
  scope: WslMoveRewriteScope,
  projects: readonly WslMoveFoldProject[]
): string[] | null {
  if (!groups) {
    return null
  }
  const added: string[] = []
  for (const key of groups) {
    if (!getProjectHeaderRepoIds(key, projects).some(scope.repoInScope)) {
      continue
    }
    const hostKey = getHostSectionCollapseKey(key, scope.destinationHostId)
    if (!groups.includes(hostKey) && !added.includes(hostKey)) {
      added.push(hostKey)
    }
  }
  return added.length > 0 ? [...groups, ...added] : null
}

/** The repos under a header key: one for `repo:<id>` and `project:…::setup:<id>`, all of a project's for `project:<id>`. */
function getProjectHeaderRepoIds(
  key: string,
  projects: readonly WslMoveFoldProject[]
): readonly string[] {
  if (key.includes(':host:')) {
    return []
  }
  if (key.startsWith('repo:')) {
    return [key.slice('repo:'.length)]
  }
  if (!key.startsWith('project:')) {
    return []
  }
  const setupIndex = key.indexOf('::setup:')
  if (setupIndex !== -1) {
    return [key.slice(setupIndex + '::setup:'.length)]
  }
  const projectId = key.slice('project:'.length)
  return projects.find((project) => project.id === projectId)?.sourceRepoIds ?? []
}
