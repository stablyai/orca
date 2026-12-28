import { yieldToEventLoop } from '../../../../../../shared/concurrency/event-loop-yield'
import { WORKTREE_REFRESH_CONCURRENCY } from './worktree-slice-constants'

// Let local listings already in the IPC queue share a render without waiting for slow scans.
export function createStartupWorktreeBatch(repoCount: number): (() => Promise<void>) | undefined {
  if (repoCount < 2) {
    return
  }
  let nextTurn: Promise<void> | undefined
  return () => {
    nextTurn ??= yieldToEventLoop().then(() => {
      nextTurn = undefined
    })
    return nextTurn
  }
}

export async function mapReposForWorktreeRefresh<TRepo extends { id: string }, TResult>(
  repos: readonly TRepo[],
  mapper: (repo: TRepo) => Promise<TResult>
): Promise<TResult[]> {
  const results = Array<TResult>(repos.length)
  let nextIndex = 0
  const workerCount = Math.min(WORKTREE_REFRESH_CONCURRENCY, repos.length)

  // Why: refresh can fire during activation/startup; bound repo scans so one UI moment can't launch every git probe at once.
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < repos.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await mapper(repos[index])
      }
    })
  )

  return results
}
