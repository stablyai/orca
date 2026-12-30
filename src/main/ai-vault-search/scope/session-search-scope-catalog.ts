import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { CatalogGroups } from '../../../shared/folder-workspaces/folder-host-group-index'
import type {
  FolderHostCatalog,
  FolderHostRepo
} from '../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Project, ProjectHostSetup } from '../../../shared/project/project-types'
import type { Repo } from '../../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

// Use the answering host’s persisted registrations to avoid Git scans.
export type SessionSearchScopeCatalog = {
  repos: readonly Pick<
    Repo,
    | 'id'
    | 'path'
    | 'kind'
    | 'folderUpgradeGitRootPath'
    | 'worktreeBasePath'
    | 'connectionId'
    | 'executionHostId'
  >[]
  executionHostId: ExecutionHostId
  // Every host's rows, since a folder can inherit its host from its group or repos; read only by folder scopes.
  readFolderHostState(): SessionSearchFolderHostState
  projects: readonly Pick<Project, 'id' | 'sourceRepoIds'>[]
  projectHostSetups: readonly Pick<
    ProjectHostSetup,
    'projectId' | 'repoId' | 'path' | 'worktreeBasePath'
  >[]
  worktreeMeta: Readonly<
    Record<
      string,
      Pick<WorktreeMeta, 'projectId' | 'priorWorktreeIds' | 'taskFolderRoot'> &
        Partial<Pick<WorktreeMeta, 'isArchived'>>
    >
  >
  settings: Pick<GlobalSettings, 'workspaceDir' | 'nestWorkspaces' | 'workspaceDirHistory'>
}

export type SessionSearchFolderHostState = {
  folderWorkspaces: FolderHostCatalog['folderWorkspaces']
  projectGroups: CatalogGroups
  repos: readonly FolderHostRepo[]
}

export type SessionSearchScopeCatalogSource = () => SessionSearchScopeCatalog | null

// Hosts without a catalog must reject scopes rather than widen searches.
let readCatalog: SessionSearchScopeCatalogSource | null = null

export function installSessionSearchScopeCatalogSource(
  source: SessionSearchScopeCatalogSource | null
): void {
  readCatalog = source
}

export function sessionSearchScopeCatalog(): SessionSearchScopeCatalog | null {
  return readCatalog?.() ?? null
}
