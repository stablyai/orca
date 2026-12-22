import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { PER_REPO_FETCH_LIMIT } from '../../../../../shared/work-items/work-item-pagination'
import { getTaskSourceCacheScope } from '../../../../../shared/work-items/task-source-context'
import { isGitHubWorkItemsQueryTooLarge } from '../../../../../shared/github/work-items/work-items-query-bounds'
import { workItemsCacheKey } from '../cache/cache-identity'
import { isFresh, WORK_ITEMS_CACHE_TTL } from '../cache/cache-policy'
import { findGitHubWorkItemRepo, getWorkItemsCacheKeyForOwner } from './work-item-routing'

// Sync, so it stays in the boot slice while the async aggregate fetches load on demand.
export const createWorkItemPrefetchAction = (
  get: Parameters<StateCreator<AppState>>[1]
): Pick<GitHubSlice, 'prefetchWorkItems'> => ({
  prefetchWorkItems: (repoId, repoPath, limit = PER_REPO_FETCH_LIMIT, query = '', options) => {
    if (isGitHubWorkItemsQueryTooLarge(query)) {
      return
    }
    const requestState = get()
    const repo = findGitHubWorkItemRepo(requestState, repoId, repoPath, options?.sourceContext)
    const key =
      options?.sourceContext?.provider === 'github'
        ? workItemsCacheKey(
            repoId,
            limit,
            query,
            getTaskSourceCacheScope(options.sourceContext),
            repo && githubTaskBinding(repo)
          )
        : getWorkItemsCacheKeyForOwner(requestState, repoId, limit, query, repoPath)
    const cached = get().workItemsCache[key]
    if (isFresh(cached, WORK_ITEMS_CACHE_TTL)) {
      return
    }
    void get()
      .fetchWorkItems(repoId, repoPath, limit, query, options)
      .catch(() => {})
  }
})
