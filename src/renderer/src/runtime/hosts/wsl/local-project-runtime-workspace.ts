import type { AppState } from '@/store/types'
import { getIndexedWorktreeById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  findLocalFolderWorkspaceRuntimeRepo,
  resolveQualifiedFolderWorkspaceResult
} from '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

type RuntimeWorkspaceState = Pick<AppState, 'activeWorktreeId' | 'repos' | 'worktreesByRepo'> &
  Partial<Pick<AppState, 'folderWorkspaces' | 'projectGroups' | 'activeWorkspaceExecutionHostId'>>

const EMPTY_WORKTREES_BY_REPO: AppState['worktreesByRepo'] = {}

export function getProjectRuntimeFolder(
  state: RuntimeWorkspaceState,
  worktreeId: string,
  hostId?: ExecutionHostId
) {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type !== 'folder') {
    return null
  }
  const result = resolveQualifiedFolderWorkspaceResult(
    state,
    scope.folderWorkspaceId,
    hostId ??
      (worktreeId === state.activeWorktreeId
        ? (state.activeWorkspaceExecutionHostId ?? undefined)
        : undefined)
  )
  return result.kind === 'selected' ? result.value : null
}

export function getLocalFolderRuntimeWorkspace(
  state: RuntimeWorkspaceState,
  worktreeId?: string | null
) {
  const targetWorktreeId = worktreeId ?? state.activeWorktreeId
  const folder = targetWorktreeId ? getProjectRuntimeFolder(state, targetWorktreeId) : null
  return folder && !folder.connectionId && folder.hostId === LOCAL_EXECUTION_HOST_ID
    ? folder.workspace
    : null
}

export function getLocalProjectRuntimeWorkspace(
  state: RuntimeWorkspaceState,
  worktreeId?: string | null,
  selectedFolder?: FolderWorkspace
): Pick<Worktree, 'id' | 'repoId' | 'projectId' | 'path' | 'hostId'> | null {
  const targetWorktreeId = worktreeId ?? state.activeWorktreeId
  if (!targetWorktreeId) {
    return null
  }
  const scope = parseWorkspaceKey(targetWorktreeId)
  if (scope?.type !== 'folder') {
    return (
      getIndexedWorktreeById(
        selectWorktreesByRepo(state) ?? EMPTY_WORKTREES_BY_REPO,
        targetWorktreeId
      ) ?? null
    )
  }
  const folderState = {
    folderWorkspaces: state.folderWorkspaces ?? [],
    projectGroups: state.projectGroups ?? [],
    repos: state.repos
  }
  const selected = selectedFolder ? null : getProjectRuntimeFolder(state, targetWorktreeId)
  const folder =
    selectedFolder ??
    (selected && {
      ...selected.workspace,
      executionHostId: selected.hostId,
      connectionId: selected.connectionId
    }) ??
    undefined
  const repo = findLocalFolderWorkspaceRuntimeRepo(folderState, scope.folderWorkspaceId, folder)
  return folder && repo
    ? {
        id: targetWorktreeId,
        repoId: repo.id,
        path: folder.folderPath,
        hostId: getRepoExecutionHostId(folder)
      }
    : null
}
