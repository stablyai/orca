const listenersByWorktree = new Map<string, Set<() => void>>()

/** Fires for accepted status reads that left the entries array alone, which no store subscriber sees. */
export function onUnchangedGitStatus(worktreeId: string, listener: () => void): () => void {
  const listeners = listenersByWorktree.get(worktreeId) ?? new Set()
  listenersByWorktree.set(worktreeId, listeners.add(listener))
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && listenersByWorktree.get(worktreeId) === listeners) {
      listenersByWorktree.delete(worktreeId)
    }
  }
}

export function notifyUnchangedGitStatus(worktreeId: string): void {
  for (const listener of listenersByWorktree.get(worktreeId) ?? []) {
    listener()
  }
}
