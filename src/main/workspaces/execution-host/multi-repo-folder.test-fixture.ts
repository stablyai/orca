import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../shared/repository/repo-types'

const repo = (id: string): Repo => ({
  id,
  path: `C:\\dev\\mono\\${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  projectGroupId: 'g'
})

export const multiRepoFolder: FolderWorkspace = {
  id: 'fw',
  projectGroupId: 'g',
  name: 'mono',
  folderPath: 'C:\\dev\\mono',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
}

const group: ProjectGroup = {
  id: 'g',
  name: 'g',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0
}

/** A local Windows-drive folder spanning two repos, with the global runtime set to WSL. */
export function multiRepoFolderStore(distro: string) {
  const repos = [repo('a'), repo('b')]
  return {
    getSettings: () => ({ localWindowsRuntimeDefault: { kind: 'wsl' as const, distro } }),
    getProjects: () => [],
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((entry) => entry.id === id),
    getFolderWorkspaces: () => [multiRepoFolder],
    getProjectGroups: () => [group]
  }
}
