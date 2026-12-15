import { LayoutGrid } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resumeEphemeralVmWorkspace } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { addToGridView } from '@/lib/workspace/grid-view/grid-view-layout'
import {
  addWorkspaceToGridView,
  gridViewStore,
  useCanUseGridView,
  useGridViewColumns
} from '@/lib/workspace/grid-view/grid-view-store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** Adds the workspace to the grid view and makes it active, which also mounts its surface. */
export function AddToGridViewMenuItem({
  worktreeId,
  executionHostId,
  disabled
}: {
  worktreeId: string
  /** The host of the row it was opened from, so a host twin opens the chosen copy. */
  executionHostId?: ExecutionHostId
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const columns = useGridViewColumns()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const available = useCanUseGridView()
  if (!available) {
    return null
  }
  const inView = columns.some((column) => column.includes(worktreeId))
  const full = !inView && addToGridView(columns, worktreeId) === null
  return (
    <DropdownMenuItem
      onSelect={() => {
        const before = gridViewStore.getState()
        if (!addWorkspaceToGridView(worktreeId, activeWorktreeId, executionHostId)) {
          return
        }
        // A refused open (blocked path, missing workspace) leaves the grid as it was.
        if (
          !activateAndRevealWorkspace(worktreeId, executionHostId ? { executionHostId } : undefined)
        ) {
          gridViewStore.setState(before, true)
          return
        }
        // A suspended VM workspace wakes as it would when opened from the sidebar.
        void resumeEphemeralVmWorkspace(worktreeId)
      }}
      disabled={disabled || inView || full}
    >
      <LayoutGrid className="size-3.5" />
      {full
        ? t('gridView.menu.viewFull', 'View Is Full')
        : t('gridView.menu.addToView', 'Add to View')}
    </DropdownMenuItem>
  )
}
