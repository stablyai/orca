import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  findIndexedWorktreeOwner,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import '../../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import { getFolderWorkspaceHostId } from '../../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  getWorktreeExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { folderWorkspaceToWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** Resolves the edited workspace within its execution host, including folders. */
export function useWorktreeMetaWorkspace(args: {
  worktreeId: string
  /** The repo bucket the opening row belongs to, when it knows. */
  ownerRepoId: string | null
  executionHostId?: ExecutionHostId
}): {
  worktree: Worktree | undefined
  isFolderWorkspace: boolean
  workspaceHostId: ExecutionHostId | undefined
} {
  const { worktreeId, ownerRepoId, executionHostId } = args
  const workspaceScope = useMemo(() => parseWorkspaceKey(worktreeId), [worktreeId])
  const indexedWorktree = useAppStore((s) => {
    // Prefer the dialog’s host over an ambiguous owner-index result for twin workspace IDs.
    const owner = executionHostId
      ? findIndexedWorktreeOwnerForHost(selectWorktreesByRepo(s), worktreeId, executionHostId)
      : findIndexedWorktreeOwner(selectWorktreesByRepo(s), worktreeId)
    return owner && (!ownerRepoId || owner.repoId === ownerRepoId)
      ? selectWorktreesByRepo(s)[owner.repoId]?.find((item) => item === owner)
      : undefined
  })
  // Folder rows need a separate selector; keep the stored reference stable and project outside the subscription.
  const folderWorkspace = useAppStore((s) => {
    if (workspaceScope?.type !== 'folder') {
      return null
    }
    const candidates = selectFolderWorkspaces(s).filter(
      (item) =>
        item.id === workspaceScope.folderWorkspaceId &&
        (!executionHostId || getFolderWorkspaceHostId(item, s.projectGroups) === executionHostId)
    )
    return candidates.length === 1 ? candidates[0] : null
  })
  const worktree = useMemo(
    () => (folderWorkspace ? folderWorkspaceToWorktree(folderWorkspace) : indexedWorktree),
    [folderWorkspace, indexedWorktree]
  )
  const workspaceHostId = worktree
    ? worktree.runtimeOwnerEnvironmentId
      ? toRuntimeExecutionHostId(worktree.runtimeOwnerEnvironmentId)
      : (executionHostId ?? getWorktreeExecutionHostId(worktree, undefined))
    : undefined
  return {
    worktree,
    isFolderWorkspace: workspaceScope?.type === 'folder',
    workspaceHostId
  }
}
