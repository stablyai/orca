import { translate } from '@/i18n/i18n'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { findKnownWorktreeById } from '@/store/slices/worktrees/listing/detected-worktree-meta'
import { useAppStore } from '@/store/index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceIdentity } from '../../../../shared/window-ownership/window-claims'
import type {
  OwnershipMoveFailedNotice,
  OwnershipMovedNotice
} from '../../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export function resolveMovedItemLabel(notice: OwnershipMovedNotice): string {
  const state = useAppStore.getState()
  if (notice.closedItem?.kind === 'project') {
    const { repoId, hostId } = notice.closedItem
    const repo =
      state.repos.find((r) => r.id === repoId && getRepoExecutionHostId(r) === hostId) ??
      state.repos.find((r) => r.id === repoId)
    if (repo?.displayName) {
      return repo.displayName
    }
  }
  const firstIdentity = notice.workspaces[0]
  const workspaceKey =
    notice.closedItem?.kind === 'workspace'
      ? notice.closedItem.workspaceKey
      : firstIdentity
        ? getWorktreeIdFromHostIdentity(firstIdentity)
        : null
  const hostId =
    notice.closedItem?.kind === 'workspace'
      ? notice.closedItem.hostId
      : firstIdentity
        ? getExecutionHostIdFromWorktreeHostIdentity(firstIdentity)
        : null
  if (workspaceKey) {
    const parsed = parseWorkspaceKey(workspaceKey)
    if (parsed?.type === 'folder') {
      const folder = selectFolderWorkspaces(state).find(
        (item) => item.id === parsed.folderWorkspaceId
      )
      if (folder?.name) {
        return folder.name
      }
    }
    const worktree = findKnownWorktreeById(state, workspaceKey, hostId ?? undefined)
    const label = worktree ? resolveWorktreeDisplayName(worktree) : ''
    if (label) {
      return label
    }
    return workspaceKey
  }
  return translate('window.ownership.workspaceFallback', 'Workspace')
}

export function resolveFirstReturnedWorkspace(notice: OwnershipMovedNotice): {
  workspaceKey: string
  hostId: ReturnType<typeof getExecutionHostIdFromWorktreeHostIdentity>
} | null {
  const firstIdentity = notice.workspaces[0]
  if (firstIdentity) {
    return {
      workspaceKey: getWorktreeIdFromHostIdentity(firstIdentity),
      hostId: getExecutionHostIdFromWorktreeHostIdentity(firstIdentity)
    }
  }
  if (notice.closedItem?.kind === 'workspace') {
    return {
      workspaceKey: notice.closedItem.workspaceKey,
      hostId: notice.closedItem.hostId
    }
  }
  return null
}

export function resolveWorkspaceIdentityLabel(workspaceIdentity: WorkspaceIdentity): string {
  const state = useAppStore.getState()
  const workspaceKey = getWorktreeIdFromHostIdentity(workspaceIdentity)
  const hostId = getExecutionHostIdFromWorktreeHostIdentity(workspaceIdentity)
  const parsed = parseWorkspaceKey(workspaceKey)
  if (parsed?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find(
      (item) => item.id === parsed.folderWorkspaceId
    )
    if (folder?.name) {
      return folder.name
    }
  }
  const worktree = findKnownWorktreeById(state, workspaceKey, hostId ?? undefined)
  const label = worktree ? resolveWorktreeDisplayName(worktree) : ''
  return label || workspaceKey
}

export function moveFailedMessage(notice: OwnershipMoveFailedNotice): string {
  if (notice.reason === 'no_active_workspace') {
    return translate(
      'window.ownership.moveFailedNoActiveWorkspace',
      'Select a workspace before moving it to a new window'
    )
  }
  if (notice.reason === 'workspace_archived') {
    return translate(
      'window.ownership.moveFailedArchived',
      'Archived workspaces cannot be opened in a new window'
    )
  }
  return translate('window.ownership.moveFailedTitle', 'Could not move workspace to window')
}
