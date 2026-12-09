import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useCanUseGridView } from '@/lib/workspace/grid-view/grid-view-store'
import { AddToGridViewMenuItem } from '../../workspace-actions/context-menu/AddToGridViewMenuItem'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A project with a single workspace offers "Add to View" on its header too, where people look first. */
export function RepoAddToGridViewMenuItem({
  repoId
}: {
  repoId: string
}): React.JSX.Element | null {
  const onlyWorkspaceId = useAppStore((state) => {
    const worktrees = selectWorktreesByRepo(state)[repoId] ?? []
    return worktrees.length === 1 ? worktrees[0]!.id : null
  })
  const executionHostId = useAppStore((state) => {
    const repo = state.repos.find((candidate) => candidate.id === repoId)
    return repo ? getRepoExecutionHostId(repo) : undefined
  })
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
