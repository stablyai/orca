import type { Worktree } from './workspace-list-types'

export const isFolderWorkspace = (row: Worktree): boolean =>
  row.workspaceKind === 'folder-workspace'

// Like desktop, a lane lists its folder workspaces after its worktrees, both in the list's sort order.
export function withFolderWorkspacesLast(worktrees: readonly Worktree[]): readonly Worktree[] {
  if (!worktrees.some(isFolderWorkspace)) {
    return worktrees
  }
  return [
    ...worktrees.filter((row) => !isFolderWorkspace(row)),
    ...worktrees.filter(isFolderWorkspace)
  ]
}
