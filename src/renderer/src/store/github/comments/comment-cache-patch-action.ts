import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { prCommentsCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import { inflightCommentsRequests } from '../requests/request-coordination'
import { getGitHubRepoSourceSettings } from '../work-items/work-item-routing'
import { patchUncachedPostedPRComment } from './pr-comment-cache'

// Sync, so it stays in the boot slice while the async comment actions load on demand.
export const createCommentCachePatchAction = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'patchCachedPRComments'> => ({
  patchCachedPRComments: (repoPath, prNumber, updater, options) => {
    let repo
    try {
      repo = findRepoForGitHubOwner(
        get(),
        options?.repoId,
        repoPath,
        options?.repoOwnerExecutionHostId
      )
    } catch {
      // A saved edit still succeeded if its owning repository disappeared during the write.
      return
    }
    const repoId = options?.repoId ?? repo?.id
    const requestSettings = getGitHubRepoSourceSettings(get(), repo, options?.sourceContext)
    const cacheKey = sourceScopedRepoCacheKey({
      repoPath,
      repoId,
      suffix: prCommentsCacheSuffix(prNumber, options?.prRepo),
      settings: requestSettings,
      connectionId: repo?.connectionId,
      executionHostId: repo?.executionHostId,
      sourceContext: options?.sourceContext,
      hasRepoOwner: repo !== undefined
    })
    // Replay saved changes on the pending reply even if the cached list has been evicted.
    inflightCommentsRequests.get(cacheKey)?.patches.push(updater)
    set((state) => {
      const entry = state.commentsCache[cacheKey]
      if (!entry?.data) {
        const nextUncached = patchUncachedPostedPRComment(
          state.uncachedPostedPRComments,
          cacheKey,
          updater
        )
        return nextUncached === state.uncachedPostedPRComments
          ? state
          : { uncachedPostedPRComments: nextUncached }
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
