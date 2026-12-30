export type WorktreeDisplayNameSource = {
  worktreeId?: string
  id?: string
  displayName?: string | null
  repo?: string | null
}

/** The host sends Git's full ref, or none in a sparse row; rows and searches use the name the desktop shows. */
export function shortBranchName(branch: string | null | undefined): string {
  return branch?.replace(/^refs\/heads\//, '') ?? ''
}

export function getLiveWorktreeDisplayName(
  worktrees: readonly WorktreeDisplayNameSource[],
  worktreeId: string
): string | null {
  const worktree = worktrees.find((item) => (item.worktreeId ?? item.id) === worktreeId)
  if (!worktree) {
    return null
  }
  const displayName = worktree.displayName?.trim()
  if (displayName) {
    return displayName
  }
  return worktree.repo?.trim() || null
}
