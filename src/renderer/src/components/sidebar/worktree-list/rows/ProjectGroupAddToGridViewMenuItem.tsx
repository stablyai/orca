import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCanUseGridView } from '@/lib/workspace/grid-view/grid-view-store'
import { onlyFolderWorkspaceKeyOfProjectGroup } from '@/lib/workspace/grid-view/grid-view-sidebar-drag'
import { AddToGridViewMenuItem } from '../../workspace-actions/context-menu/AddToGridViewMenuItem'
import { WorkspaceLaterMenuItem } from '../../workspace-actions/context-menu/WorkspaceLaterMenuItem'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A folder project with a single workspace offers "Add to View" and "Come Back Later" on its header too, like a repo project. */
export function ProjectGroupAddToGridViewMenuItem({
  projectGroupId,
  hostId
}: {
  projectGroupId: string
  hostId?: ExecutionHostId
}): React.JSX.Element | null {
  const onlyWorkspaceKey = useAppStoreFields(['folderWorkspaces', 'projectGroups'], (state) =>
    onlyFolderWorkspaceKeyOfProjectGroup(state, projectGroupId, hostId)
  )
  const available = useCanUseGridView()
  if (!onlyWorkspaceKey || !available) {
    return null
  }
  return (
    <>
      <AddToGridViewMenuItem
        worktreeId={onlyWorkspaceKey}
        executionHostId={hostId}
        disabled={false}
      />
      <WorkspaceLaterMenuItem worktreeId={onlyWorkspaceKey} disabled={false} />
      <DropdownMenuSeparator />
    </>
  )
}
