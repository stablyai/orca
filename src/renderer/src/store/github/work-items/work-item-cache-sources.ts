import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { workItemsCacheKey } from '../cache/cache-identity'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import type { AppState } from '../../types'

export function findCachedWorkItemSources(
  state: AppState,
  repoId: string,
  limit: number,
  repoPath?: string
) {
  const cache = state.workItemsCache
  const repo = findRepoForGitHubOwner(state, repoId, repoPath ?? '')
  const binding = repo && githubTaskBinding(repo)
  const hostScope = repo ? getRepoExecutionHostId(repo) : undefined
  const primary = cache[workItemsCacheKey(repoId, limit, '', hostScope, binding)]?.sources
  if (primary) {
    return primary
  }
  // Why: only scopes this repo row's own reads write; a pinned task source may read another repo under the same binding.
  // Resolved on the first same-binding entry outside the host bucket, since most cache entries fail the cheap checks.
  let taskPageScope: string | null | undefined
  for (const [key, entry] of Object.entries(cache)) {
    const read = entry.collection
    if (!entry.sources || !read || entry.sourceBinding !== binding) {
      continue
    }
    if (read.cacheScope !== hostScope) {
      if (taskPageScope === undefined) {
        const taskPageSource = getTaskPageRepoSourceContext(repo, 'github')
        taskPageScope = taskPageSource ? getTaskSourceCacheScope(taskPageSource) : null
      }
      if (read.cacheScope !== taskPageScope) {
        continue
      }
    }
    if (key === workItemsCacheKey(repoId, read.limit, read.query, read.cacheScope, binding)) {
      return entry.sources
    }
  }
  return null
}
