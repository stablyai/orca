const revisionByWorktree = new Map<string, number>()
const listeners = new Set<() => void>()

/** Count accepted status reads, including ones setGitStatus keeps by identity, for state Git status cannot fingerprint. */
export function bumpGitStatusReadRevision(worktreeId: string): void {
  if (listeners.size === 0) {
    return
  }
  revisionByWorktree.set(worktreeId, (revisionByWorktree.get(worktreeId) ?? 0) + 1)
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeGitStatusReadRevision(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getGitStatusReadRevision(worktreeId: string): number {
  return revisionByWorktree.get(worktreeId) ?? 0
}
