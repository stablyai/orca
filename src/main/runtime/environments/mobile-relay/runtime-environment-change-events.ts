/** What a server's client event means to a desktop relaying it: a workspace change, a row change, or nothing. */
export function serverClientEventChange(
  message: unknown
): 'ready' | 'worktreesChanged' | 'reposChanged' | 'rows' | null {
  if (typeof message !== 'object' || message === null || !('type' in message)) {
    return null
  }
  const { type } = message
  // Same row events a phone's own worktree.ps listens for; none of them moves the project catalog.
  if (
    type === 'worktreeRowsChanged' ||
    type === 'agentListChanged' ||
    type === 'workspaceMetadataSet' ||
    type === 'pullRequestChanged' ||
    type === 'worktreeTerminalSleepState'
  ) {
    return 'rows'
  }
  return type === 'ready' || type === 'worktreesChanged' || type === 'reposChanged' ? type : null
}
