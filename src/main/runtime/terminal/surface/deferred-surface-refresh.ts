/** Merge a suppressed refresh request into pending quit-deferred row refresh state. */
export function mergeDeferredSurfaceRefresh(
  current: 'all' | 'changed' | null,
  also: Set<string>,
  only: Iterable<string> | undefined,
  changedOnly: boolean
): 'all' | 'changed' | null {
  if (only === undefined) {
    return current === 'all' || !changedOnly ? 'all' : 'changed'
  }
  if (current !== 'all') {
    for (const worktreeId of only) {
      also.add(worktreeId)
    }
  }
  return current
}
