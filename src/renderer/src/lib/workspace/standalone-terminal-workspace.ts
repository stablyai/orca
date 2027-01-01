import type { AppState } from '@/store/types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isStandaloneTerminalWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

/** Its host leaves a large folder unwatched, so its files and tree catch up on window focus. */
export function isStandaloneTerminalWorkspace(
  state: Pick<AppState, 'folderWorkspaces'>,
  worktreeId: string | null | undefined
): boolean {
  const folder = selectFolderWorkspaces(state).find(
    (entry) => folderWorkspaceKey(entry.id) === worktreeId
  )
  return !!folder && isStandaloneTerminalWorktree(getFolderWorkspaceWorktree(folder))
}
