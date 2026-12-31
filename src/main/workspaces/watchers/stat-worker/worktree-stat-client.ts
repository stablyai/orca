import { realpath } from 'node:fs/promises'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import { resolveGitCommonDir, resolveGitDir } from '../../../git/source-control/resolve-git-dir'
import type { WorktreeStatQuery, WorktreeStatResult } from './worktree-stat-protocol'

export const WORKTREE_STAT_RETRY_MS = 2_000

let nextOwner = 0
let revision = 0
const loadQueries = memoizeSuccessfulLoad(() =>
  import('./worktree-stat-queries').then((m) => new m.WorktreeStatQueries())
)

export function createWorktreeStatOwner(): { owner: number; forget: () => void } {
  const owner = ++nextOwner
  const forget = (): void => {
    void loadQueries.peek()?.then((q) => q.forget(owner))
  }
  return { owner, forget }
}

/** A folder that returned and leaves again before the next Git look must not count as missing all along. */
export async function forgetMissingGitPath(path: string): Promise<void> {
  const queries = await loadQueries.peek()?.catch(() => null)
  if (!queries) {
    return
  }
  // Git looks use the real path; the caller may have a link.
  queries.forgetMissing(await realpath(path).catch(() => path))
  // The Git folder can be elsewhere, on a drive that is still away: only one that was found starts again.
  const commonDir = await resolveGitDir(path)
    .then(resolveGitCommonDir)
    .then((gitDir) => realpath(gitDir))
    .catch(() => null)
  if (commonDir) {
    queries.forgetMissing(commonDir)
  }
}

export async function readWorktreeStats(
  query: WorktreeStatQuery,
  signal?: AbortSignal,
  bootstrap = false
): Promise<WorktreeStatResult> {
  if (bootstrap) {
    const deadline = new AbortController()
    const expired = Promise.withResolvers<never>()
    const timeout = setTimeout(() => {
      deadline.abort()
      expired.reject(deadline.signal.reason)
    }, 5_000)
    timeout.unref?.()
    const bounded = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal
    return Promise.race([readWorktreeStats(query, bounded), expired.promise]).finally(() =>
      clearTimeout(timeout)
    )
  }
  const queries = await loadQueries()
  return queries.run(query, ++revision, signal)
}
