import { getHostSectionCollapseKey } from '../../../../shared/sidebar-list/hosts/host-section-collapse'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getProjectGroupHeaderKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { WslMoveRewriteScope } from './wsl-move-rewrite-scope'

/** What names the headers a moved repo or folder workspace sits under. */
export type WslMoveFoldCatalog = {
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds'>[]
  repos: readonly Pick<Repo, 'id' | 'projectGroupId'>[]
  folderWorkspaces: readonly Pick<FolderWorkspace, 'id' | 'projectGroupId'>[]
  projectGroups: readonly Pick<ProjectGroup, 'id' | 'parentGroupId'>[]
}

/** A folded project or project-group header over a moved project gains its host copy's key, since each host's copy folds on its own. */
export function addHostProjectGroups(
  groups: string[] | undefined,
  scope: WslMoveRewriteScope,
  catalog: WslMoveFoldCatalog
): string[] | null {
  if (!groups) {
    return null
  }
  const added: string[] = []
  const movedGroupKeys = getMovedProjectGroupKeys(scope, catalog)
  for (const key of groups) {
    if (
      !movedGroupKeys.has(key) &&
      !getProjectHeaderRepoIds(key, catalog.projects).some(scope.repoInScope)
    ) {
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
  projects: WslMoveFoldCatalog['projects']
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

/** The groups of the moved repos and folder workspaces, with every group around them. */
function getMovedProjectGroupKeys(
  scope: WslMoveRewriteScope,
  catalog: WslMoveFoldCatalog
): ReadonlySet<string> {
  const parentById = new Map(catalog.projectGroups.map((group) => [group.id, group.parentGroupId]))
  const keys = new Set<string>()
  for (const groupId of [
    ...catalog.repos.flatMap((repo) => (scope.repoInScope(repo.id) ? [repo.projectGroupId] : [])),
    ...catalog.folderWorkspaces.flatMap((folder) =>
      scope.inScope(folderWorkspaceKey(folder.id)) ? [folder.projectGroupId] : []
    )
  ]) {
    let current = groupId
    while (current && !keys.has(getProjectGroupHeaderKey(current))) {
      keys.add(getProjectGroupHeaderKey(current))
      current = parentById.get(current)
    }
  }
  return keys
}
