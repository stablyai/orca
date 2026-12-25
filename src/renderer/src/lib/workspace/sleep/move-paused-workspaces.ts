/**
 * Workspaces a project move has paused. Selecting one starts its terminals again, so until the move
 * ends here only the user may; after a commit the window reloads, which drops these.
 */
const pausedWorkspaceIds = new Set<string>()
const resumeListeners = new Set<() => void>()

export function holdWorkspacesPausedForMove(workspaceIds: Iterable<string>): void {
  for (const id of workspaceIds) {
    pausedWorkspaceIds.add(id)
  }
}

export function isWorkspacePausedForMove(workspaceId: string): boolean {
  return pausedWorkspaceIds.has(workspaceId)
}

export function resumeWorkspacesPausedForMove(workspaceIds: Iterable<string>): void {
  for (const id of workspaceIds) {
    pausedWorkspaceIds.delete(id)
  }
  for (const listener of resumeListeners) {
    listener()
  }
}

export function onWorkspacesPausedForMoveResumed(listener: () => void): () => void {
  resumeListeners.add(listener)
  return () => {
    resumeListeners.delete(listener)
  }
}
