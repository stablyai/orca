import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { prCommentsCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import {
  bumpCommentsMutationVersion,
  inflightCommentsRequests
} from '../requests/request-coordination'
import { getGitHubRepoSourceSettings } from '../work-items/work-item-routing'

// Sync, so it stays in the boot slice while the async comment actions load on demand.
export const createCommentCachePatchAction = (
  set: Parameters<StateCreator<AppState>>[0],
  get: Parameters<StateCreator<AppState>>[1]
): Pick<GitHubSlice, 'patchCachedPRComments'> => ({
  patchCachedPRComments: (repoPath, prNumber, updater, options) => {
    const repo = findRepoForGitHubOwner(
      get(),
      options?.repoId,
      repoPath,
      options?.repoOwnerExecutionHostId
    )
    const repoId = options?.repoId ?? repo?.id
    const requestSettings = getGitHubRepoSourceSettings(get(), repo, options?.sourceContext)
    const cacheKey = sourceScopedRepoCacheKey(
      repoPath,
      repoId,
      prCommentsCacheSuffix(prNumber, options?.prRepo),
      requestSettings,
      repo?.connectionId,
      repo?.executionHostId,
      options?.sourceContext,
      repo !== undefined
    )
    bumpCommentsMutationVersion(cacheKey)
    // Retire any read begun before this mutation so its stale list cannot write back to the cache.
    inflightCommentsRequests.delete(cacheKey)
    set((state) => {
      const entry = state.commentsCache[cacheKey]
      if (!entry?.data) {
        return state
      }
      const nextData = updater(entry.data)
      if (nextData === entry.data) {
        return state
      }
      return {
        commentsCache: {
          ...state.commentsCache,
          [cacheKey]: {
            ...entry,
            data: nextData
          }
        }
      }
    })
  }
})
