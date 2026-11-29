// Server workspaces the window shows only as terminal rows (never opened here): a leaf, so saves
// and view reports can skip them without the sync graph.

const listedByEnvironment = new Map<string, ReadonlySet<string>>()

export function setListedServerWorkspaces(
  environmentId: string,
  worktreeIds: ReadonlySet<string>
): void {
  if (worktreeIds.size === 0) {
    listedByEnvironment.delete(environmentId)
    return
  }
  listedByEnvironment.set(environmentId, new Set(worktreeIds))
}

export function listedServerWorkspaceIds(environmentId: string): ReadonlySet<string> | undefined {
  return listedByEnvironment.get(environmentId)
}

/** Whether any server lists this workspace unopened. */
export function isListedServerWorkspace(worktreeId: string): boolean {
  for (const ids of listedByEnvironment.values()) {
    if (ids.has(worktreeId)) {
      return true
    }
  }
  return false
}

export function hasListedServerWorkspaces(): boolean {
  return listedByEnvironment.size > 0
}
