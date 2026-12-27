// Where the unsaved text of a workspace that is gone opens, and what its new file is called.
import type { AppState } from '@/store/types'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { basename } from '@/lib/path'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'

export type DraftWorkspace = NonNullable<ClosedUnsavedFile['workspace']>

/** Another workspace of the gone one's project: the active one, else its main checkout. */
export function siblingOfGoneWorkspace(
  state: AppState,
  worktreeId: string,
  hostId: ExecutionHostId | undefined
): DraftWorkspace | null {
  const repoId = splitWorktreeIdForFilesystem(worktreeId)?.repoId
  const listed = (repoId ? (selectWorktreesByRepo(state)[repoId] ?? []) : []).flatMap((row) => {
    const executionHostId = row.hostId ?? getResolvedExecutionHostIdForWorktree(state, row.id)
    return executionHostId && (!hostId || executionHostId === hostId)
      ? [{ row, executionHostId }]
      : []
  })
  // The same project on two hosts, whichever window shows them: nothing says whose text it is.
  if (new Set(listed.map(({ executionHostId }) => executionHostId)).size > 1) {
    return null
  }
  const siblings = listed.filter(
    ({ row, executionHostId }) =>
      !row.isArchived && !row.isBare && isWorkspaceOwnedByThisWindow(row.id, executionHostId)
  )
  const sibling =
    siblings.find(({ row }) => row.id === state.activeWorktreeId) ??
    siblings.find(({ row }) => row.isMainWorktree) ??
    siblings[0]
  return sibling ? { worktreeId: sibling.row.id, executionHostId: sibling.executionHostId } : null
}

/** How a recovered text reopens; outside its own workspace its file name says where it came from. */
export function recoveredDraftPlace(
  state: AppState,
  worktreeId: string,
  workspace: DraftWorkspace | 'active' | 'wait'
): Pick<ClosedUnsavedFile, 'workspace' | 'recoveredFrom'> {
  const placed = typeof workspace === 'string' ? {} : { workspace }
  const opensIn = placed.workspace?.worktreeId ?? state.activeWorktreeId
  const gone = splitWorktreeIdForFilesystem(worktreeId)
  if (!gone || opensIn === worktreeId) {
    return placed
  }
  const isSibling = opensIn && splitWorktreeIdForFilesystem(opensIn)?.repoId === gone.repoId
  const project = isSibling ? undefined : state.repos.find(({ id }) => id === gone.repoId)
  return { ...placed, recoveredFrom: project?.displayName || basename(gone.worktreePath) }
}
