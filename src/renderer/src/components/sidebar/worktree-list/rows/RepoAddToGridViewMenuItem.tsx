import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { useCanUseGridView } from '@/lib/workspace/grid-view/grid-view-store'
import { onlyWorkspaceIdOfRepoOnHost } from '@/lib/workspace/grid-view/grid-view-sidebar-drag'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { AddToGridViewMenuItem } from '../../workspace-actions/context-menu/AddToGridViewMenuItem'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'

/** A project with a single workspace on this header's host offers "Add to View" on its header too. */
export function RepoAddToGridViewMenuItem({
  repo
}: {
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>
}): React.JSX.Element | null {
  const onlyWorkspaceId = useAppStore((state) => onlyWorkspaceIdOfRepoOnHost(state, repo))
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
      <DropdownMenuSeparator />
    </>
  )
}
