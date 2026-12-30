import { useCallback } from 'react'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { SidebarThread } from './thread-record'

/** False while the workspace is being deleted: nothing in it can open. A failed delete lists it again. */
export function useKeptWorkspace(): (row: Pick<SidebarThread, 'worktree'>) => boolean {
  const states = useAppStoreKey('deleteStateByWorktreeId')
  return useCallback(
    ({ worktree }) => !getDeleteStateForWorktreeHost(worktree, states)?.isDeleting,
    [states]
  )
}
