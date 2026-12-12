export const USAGE_WORKTREE_CANONICALIZATION_CONCURRENCY = 8

export type CanonicalizedUsageWorktree<T extends { path: string }> = T & {
  canonicalPath: string | null
}

export async function canonicalizeUsageWorktreePaths<
  T extends { path: string; canonicalPath?: string | null }
>(
  worktrees: readonly T[],
  canonicalizePath: (path: string) => Promise<string | null>,
  concurrency = USAGE_WORKTREE_CANONICALIZATION_CONCURRENCY
): Promise<CanonicalizedUsageWorktree<T>[]> {
  if (worktrees.length === 0) {
    return []
  }

  const workerCount = Math.min(worktrees.length, Math.max(1, Math.floor(concurrency)))
  const canonicalized = Array.from<CanonicalizedUsageWorktree<T>>({ length: worktrees.length })
  const resolvedPaths = new Map<string, Promise<string | null>>()
  let nextIndex = 0

  async function worker(): Promise<void> {
    while (nextIndex < worktrees.length) {
      const index = nextIndex
      nextIndex++
      const worktree = worktrees[index]
      let target = worktree.canonicalPath
      if (target === undefined) {
        let pending = resolvedPaths.get(worktree.path)
        if (!pending) {
          pending = canonicalizePath(worktree.path)
          resolvedPaths.set(worktree.path, pending)
        }
        target = await pending
      }
      canonicalized[index] = { ...worktree, canonicalPath: target }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, worker))
  return canonicalized
}
