export type WindowScopedThread = {
  worktreeId: string
}

export type ThreadWindowScope =
  | {
      kind: 'secondary'
      /** Workspaces belonging to this secondary window. */
      windowWorktreeIds: ReadonlySet<string>
    }
  | {
      kind: 'main'
      /** Workspaces currently open in other (secondary) windows. */
      otherWindowWorktreeIds: ReadonlySet<string>
      hideOtherWindows: boolean
    }

/**
 * Filters a unified thread list to the workspaces belonging to the current window.
 * - Secondary windows show only threads from their own workspaces.
 * - The main window optionally hides threads whose workspace is open in another window.
 */
export function filterThreadsByWindow<T extends WindowScopedThread>(
  threads: readonly T[],
  scope: ThreadWindowScope
): T[] {
  if (scope.kind === 'secondary') {
    return threads.filter((thread) => scope.windowWorktreeIds.has(thread.worktreeId))
  }
  if (!scope.hideOtherWindows || scope.otherWindowWorktreeIds.size === 0) {
    return [...threads]
  }
  return threads.filter((thread) => !scope.otherWindowWorktreeIds.has(thread.worktreeId))
}
