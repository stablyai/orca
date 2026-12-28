import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { Worktree } from '#shared/worktree/types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { WorktreeSlice } from '@/store/slices/worktrees/worktree-slice-contract'
import type { WorktreeMetaBatchUpdate } from '@/store/slices/worktrees/metadata/worktree-meta-update-options'

export function reportStatusFailure(): void {
  toast.error(translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again."))
}

export type StatusTarget = Pick<
  Worktree,
  'id' | 'hostId' | 'pairedFolderHostId' | 'createdAt' | 'instanceId' | 'identity'
>

export function isCurrentStatusTarget(
  row: StatusTarget,
  lookup: WorktreeSlice['getKnownWorktreeById']
): boolean {
  const current = lookup(row.id, row.hostId ?? 'local')
  if (!current) {
    return false
  }
  if (parseWorkspaceKey(row.id)?.type === 'folder') {
    return (
      row.createdAt !== undefined &&
      row.pairedFolderHostId !== null &&
      current.createdAt === row.createdAt &&
      current.pairedFolderHostId === row.pairedFolderHostId
    )
  }
  return (
    current.instanceId === row.instanceId &&
    current.identity?.key === row.identity?.key &&
    current.createdAt === row.createdAt
  )
}

export async function saveWorkspaceStatusChanges(
  updateWorktreesMeta: WorktreeSlice['updateWorktreesMeta'],
  updates: readonly WorktreeMetaBatchUpdate[]
): Promise<readonly WorktreeMetaBatchUpdate[]> {
  const requested = updates.filter((entry) => entry.updates.workspaceStatus !== undefined)
  let saved: readonly WorktreeMetaBatchUpdate[] | undefined
  try {
    saved = await updateWorktreesMeta(updates)
  } catch (error) {
    console.error('Failed to save workspace status changes:', error)
  }
  if (saved?.length !== requested.length) {
    reportStatusFailure()
  }
  return saved ?? []
}
