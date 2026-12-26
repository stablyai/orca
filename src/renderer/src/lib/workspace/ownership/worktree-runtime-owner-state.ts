import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WslMovedProject } from '../../../../../shared/wsl-move/wsl-moved-project'

export type WorktreeRuntimeOwnerState = {
  repos?: readonly (Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> &
    Partial<Pick<Repo, 'path' | 'projectGroupId' | 'kind' | 'folderUpgradeGitRootPath'>>)[]
  settings?: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null
  worktreesByRepo?: Record<
    string,
    readonly Pick<Worktree, 'id' | 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>[]
  >
  detectedWorktreesByRepo?: Record<
    string,
    {
      worktrees: readonly Pick<Worktree, 'id' | 'repoId' | 'hostId' | 'runtimeOwnerEnvironmentId'>[]
    }
  >
  folderWorkspaces?: readonly (Pick<
    FolderWorkspace,
    'id' | 'projectGroupId' | 'connectionId' | 'executionHostId'
  > &
    Partial<Pick<FolderWorkspace, 'folderPath'>>)[]
  projectGroups?: readonly (Pick<ProjectGroup, 'id' | 'connectionId' | 'executionHostId'> &
    Partial<Pick<ProjectGroup, 'parentGroupId'>>)[]
  restoredRuntimeHostIdByWorkspaceSessionKey?: Record<string, ExecutionHostId>
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
  runtimeEnvironments?: readonly { id: string }[]
  runtimeEnvironmentCatalogHydrated?: boolean
  removedRuntimeEnvironmentIds?: ReadonlySet<string>
  wslMovedProjects?: readonly WslMovedProject[]
}

export const workspaceOwnerKeys = [
  'repos',
  'settings',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'folderWorkspaces',
  'projectGroups',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'removedRuntimeEnvironmentIds',
  'wslMovedProjects'
] as const satisfies readonly (keyof WorktreeRuntimeOwnerState)[]

export function workspaceOwnerInputs(
  state: WorktreeRuntimeOwnerState,
  worktreeOwners: unknown = selectWorktreesByRepo(state)
): unknown[] {
  return [
    state.repos,
    worktreeOwners,
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.runtimeEnvironments,
    state.runtimeEnvironmentCatalogHydrated,
    state.settings,
    state.restoredRuntimeHostIdByWorkspaceSessionKey,
    state.removedRuntimeEnvironmentIds,
    state.wslMovedProjects,
    state.activeWorktreeId,
    state.activeWorkspaceExecutionHostId
  ]
}
