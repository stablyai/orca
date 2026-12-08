import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  collectDeletedWorkspaceEntries,
  type DeletedWorkspaceEntry
} from '../../../../../../shared/workspace/deleted-workspaces'

export function useDeletedWorkspaces(): DeletedWorkspaceEntry[] {
  const allWorktrees = useAllWorktrees()
  const repos = useAppStore((s) => s.repos)
  const folderWorkspaces = useAppStore(selectFolderWorkspaces)
  const projectGroups = useAppStore((s) => s.projectGroups)

  return useMemo(
    () =>
      collectDeletedWorkspaceEntries({
        worktrees: allWorktrees,
        repos,
        folderWorkspaces,
        projectGroups
      }),
    [allWorktrees, folderWorkspaces, projectGroups, repos]
  )
}
