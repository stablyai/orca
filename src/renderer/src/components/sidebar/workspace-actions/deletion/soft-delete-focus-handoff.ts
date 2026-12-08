import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'

export function softDeleteIdentityKey(id: string, hostId?: ExecutionHostId | null): string {
  return `${hostId ?? 'local'}|${id}`
}

function selectNextVisibleWorkspaceAfterSoftDelete(removedKeys: ReadonlySet<string>): {
  id: string
  hostId?: ExecutionHostId
} | null {
  const state = useAppStore.getState()
  const activeId = state.activeWorktreeId
  if (
    !activeId ||
    !removedKeys.has(softDeleteIdentityKey(activeId, state.activeWorkspaceExecutionHostId))
  ) {
    return null
  }
  const allWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
  const removedWorktree = allWorktrees.find(
    (w) =>
      w.id === activeId &&
      (!state.activeWorkspaceExecutionHostId || w.hostId === state.activeWorkspaceExecutionHostId)
  )
  const candidates = allWorktrees.filter(
    (w) =>
      !removedKeys.has(softDeleteIdentityKey(w.id, w.hostId)) &&
      !w.isArchived &&
      !isWorktreeRetiredByRemoval(w) &&
      (!removedWorktree || w.repoId === removedWorktree.repoId)
  )
  if (candidates.length > 0) {
    return { id: candidates[0].id, hostId: candidates[0].hostId }
  }
  const anyVisible = allWorktrees.find(
    (w) =>
      !removedKeys.has(softDeleteIdentityKey(w.id, w.hostId)) &&
      !w.isArchived &&
      !isWorktreeRetiredByRemoval(w)
  )
  if (anyVisible) {
    return { id: anyVisible.id, hostId: anyVisible.hostId }
  }
  const visibleFolder = selectFolderWorkspaces(state).find(
    (folder) =>
      !folder.isArchived &&
      !removedKeys.has(softDeleteIdentityKey(folderWorkspaceKey(folder.id), folder.executionHostId))
  )
  if (visibleFolder) {
    return {
      id: folderWorkspaceKey(visibleFolder.id),
      hostId: visibleFolder.executionHostId ?? undefined
    }
  }
  return null
}

export function handoffFocusAfterSoftDelete(removedKeys: ReadonlySet<string>): void {
  const state = useAppStore.getState()
  if (
    !state.activeWorktreeId ||
    !removedKeys.has(
      softDeleteIdentityKey(state.activeWorktreeId, state.activeWorkspaceExecutionHostId)
    )
  ) {
    return
  }
  const next = selectNextVisibleWorkspaceAfterSoftDelete(removedKeys)
  if (next) {
    activateAndRevealWorktree(next.id, {
      navigationIntent: 'user-open',
      ...(next.hostId ? { executionHostId: next.hostId } : {})
    })
  } else {
    state.setActiveWorktree(null)
  }
}
