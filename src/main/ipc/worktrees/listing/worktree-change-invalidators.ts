const worktreeChangeInvalidators = new Set<(repoId: string) => void>()
let worktreeChangeSeq = 0
const invalidatedAtSeq = new Map<string, number>()

/** Orders watcher arrivals against invalidations: a notice arrives only after the change it reports. */
export function nextWorktreeChangeSeq(): number {
  worktreeChangeSeq += 1
  return worktreeChangeSeq
}

/** Whether every invalidator has run, without failing, since the notice stamped `arrivalSeq` arrived. */
export function invalidatedSinceWorktreeChange(repoId: string, arrivalSeq: number): boolean {
  return (invalidatedAtSeq.get(repoId) ?? 0) > arrivalSeq
}

export function registerWorktreeChangeInvalidator(
  invalidator: (repoId: string) => void
): () => void {
  worktreeChangeInvalidators.add(invalidator)
  return () => {
    worktreeChangeInvalidators.delete(invalidator)
  }
}

export function runWorktreeChangeInvalidators(repoId: string): void {
  const invalidators = Array.from(worktreeChangeInvalidators)
  let failed = false
  for (const invalidator of invalidators) {
    try {
      invalidator(repoId)
    } catch (error) {
      failed = true
      console.warn('[worktrees] worktree change invalidator failed:', error)
    }
  }
  if (!failed) {
    invalidatedAtSeq.set(repoId, nextWorktreeChangeSeq())
  }
}
