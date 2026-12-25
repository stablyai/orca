import { Archive, ArchiveRestore } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { currentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  canArchiveInSidebar,
  isSidebarArchived,
  sidebarArchiveIndex
} from '../../../../../../shared/sidebar-list/selection/sidebar-archive'
import type { Worktree } from '../../../../../../shared/worktree/types'

export function WorktreeArchiveMenuItem({
  worktrees,
  disabled
}: {
  worktrees: readonly Worktree[]
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const allArchived = useAppStoreKey('sidebarArchivedWorkspaceKeys', (keys) => {
    const index = sidebarArchiveIndex(keys)
    return worktrees.every((worktree) => isSidebarArchived(worktree, index))
  })
  if (
    !canArchiveInSidebar(currentWindowProjectScope()) ||
    worktrees.length === 0 ||
    worktrees.some((worktree) => worktree.isArchived)
  ) {
    return null
  }
  const Icon = allArchived ? ArchiveRestore : Archive
  return (
    <DropdownMenuItem
      onSelect={() => appStoreActions.setWorkspacesArchivedInSidebar(worktrees, !allArchived)}
      disabled={disabled}
    >
      <Icon className="size-3.5" />
      {allArchived
        ? t('auto.components.sidebar.WorktreeContextMenu.unarchiveWorkspace', 'Unarchive')
        : t('auto.components.sidebar.WorktreeContextMenu.archiveWorkspace', 'Archive')}
    </DropdownMenuItem>
  )
}
