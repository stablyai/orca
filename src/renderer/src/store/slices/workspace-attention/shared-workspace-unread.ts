import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { AppState } from '../../types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'
import type { WorktreeMeta } from '../../../../../shared/worktree/meta-types'
import { applyDetectedWorktreeUpdates } from '../worktrees/listing/detected-worktree-meta'
import { applyWorktreeUpdates } from '../worktrees/metadata/worktree-meta-update-application'
import type { WorkspaceAttentionSet } from './workspace-attention-contract'

/** Preserves this desktop's local unread flags and drops host flags on shared-bot catalog refreshes. */
export function preserveLocalSharedUnread<T extends { id: string; isUnread?: boolean }>(
  hostId: string | undefined,
  fetched: T[],
  previous: readonly T[] | undefined,
  matchesHost: (row: T) => boolean
): T[] {
  const parsed = parseExecutionHostId(hostId)?.id
  if (!parsed || !isSharedBotHost(parsed)) {
    return fetched
  }
  const localUnread = new Set(
    (previous ?? []).filter((row) => row.isUnread && matchesHost(row)).map((row) => row.id)
  )
  return fetched.map((row) => {
    const isUnread = localUnread.has(row.id)
    return row.isUnread === isUnread ? row : { ...row, isUnread }
  })
}

export function patchWorktreeUnreadState(
  state: AppState,
  worktreeId: string,
  updates: Partial<WorktreeMeta>,
  host?: ExecutionHostId,
  bumpSort = false
): Partial<AppState> {
  const currentWorktrees = selectWorktreesByRepo(state)
  const currentDetected = selectDetectedWorktreesByRepo(state)
  const nextWorktrees = applyWorktreeUpdates(currentWorktrees, worktreeId, updates, host)
  const nextDetected = applyDetectedWorktreeUpdates(currentDetected, worktreeId, updates, host)
  return {
    ...(nextWorktrees !== currentWorktrees
      ? {
          worktreesByRepo: nextWorktrees,
          ...(bumpSort ? { sortEpoch: state.sortEpoch + 1 } : {})
        }
      : {}),
    ...(nextDetected !== currentDetected ? { detectedWorktreesByRepo: nextDetected } : {})
  }
}

/** Local-only unread toggle for shared-bot rows, which never write unread marks to the owner's host. */
export function setSharedWorkspaceUnreadLocal(
  set: WorkspaceAttentionSet,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  isUnread: boolean
): void {
  const scope = parseWorkspaceKey(worktreeId)
  if (scope?.type === 'folder') {
    set((s) => ({
      folderWorkspaces: s.folderWorkspaces.map((workspace) =>
        workspace.id === scope.folderWorkspaceId &&
        getFolderWorkspaceHostId(workspace, s.projectGroups) === executionHostId
          ? { ...workspace, isUnread }
          : workspace
      )
    }))
    return
  }
  set((s) => patchWorktreeUnreadState(s, worktreeId, { isUnread }, executionHostId))
}
