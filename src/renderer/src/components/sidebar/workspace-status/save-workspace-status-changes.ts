import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { WorktreeSlice } from '@/store/slices/worktrees/worktree-slice-contract'
import type { WorktreeMetaBatchUpdate } from '@/store/slices/worktrees/metadata/worktree-meta-update-options'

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
    toast.error(
      translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again.")
    )
  }
  return saved ?? []
}
