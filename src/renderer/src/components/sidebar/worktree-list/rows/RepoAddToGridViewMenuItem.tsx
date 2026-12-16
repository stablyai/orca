import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCanUseGridView } from '@/lib/workspace/grid-view/grid-view-store'
import { onlyWorkspaceIdOfRepoOnHost } from '@/lib/workspace/grid-view/grid-view-sidebar-drag'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { AddToGridViewMenuItem } from '../../workspace-actions/context-menu/AddToGridViewMenuItem'
import { WorkspaceLaterMenuItem } from '../../workspace-actions/context-menu/WorkspaceLaterMenuItem'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

/** A project with a single workspace on this header's host offers "Add to View" and "Come Back Later" on its header too. */
export function RepoAddToGridViewMenuItem({
  repo
}: {
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>
}): React.JSX.Element | null {
  const onlyWorkspaceId = useAppStoreFields(['worktreesByRepo'], (state) =>
    onlyWorkspaceIdOfRepoOnHost(state, repo)
  )
  const executionHostId: ExecutionHostId = getRepoExecutionHostId(repo)
  const available = useCanUseGridView()
  if (!onlyWorkspaceId || !available) {
    return null
  }
  return (
    <>
      <AddToGridViewMenuItem
        worktreeId={onlyWorkspaceId}
        executionHostId={executionHostId}
        disabled={false}
      />
      <WorkspaceLaterMenuItem worktreeId={onlyWorkspaceId} disabled={false} />
      <DropdownMenuSeparator />
    </>
  )
}
