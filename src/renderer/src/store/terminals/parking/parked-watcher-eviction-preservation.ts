/** Store-free coordination so worktree LRU eviction hands live parked watchers to the parent without stopping pending bell/idle timers. */
const preservedWorktreeIds = new Set<string>()

export function preserveParkedWatcherOnEviction(worktreeId: string): void {
  preservedWorktreeIds.add(worktreeId)
}

export function consumePreservedParkedWatcherEviction(worktreeId: string): boolean {
  return preservedWorktreeIds.delete(worktreeId)
}

export function clearPreservedParkedWatcherEviction(worktreeId?: string): void {
  if (worktreeId === undefined) {
    preservedWorktreeIds.clear()
  } else {
    preservedWorktreeIds.delete(worktreeId)
  }
}
