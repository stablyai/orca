import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { hostedReviewOwnerIpcArgs } from '../../slices/hosted-review/hosted-review-cache-state'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import {
  markPRCommentThreadResolved,
  restorePRCommentThreadSnapshot
} from '@/lib/source-control/review/comments/pr-comment-thread-resolution'
import { prCommentsCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'
import {
  inflightCommentsRequests,
  pendingReviewThreadResolutions,
  type PendingReviewThreadResolution
} from '../requests/request-coordination'
import {
  reviewThreadInFlightKey,
  withReviewThreadInFlight
} from './review-thread-resolution-in-flight'

export const createReviewThreadActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'resolveReviewThread'> => ({
  resolveReviewThread: async (repoPath, prNumber, threadId, resolve, options) => {
    try {
      const repo = findRepoForGitHubOwner(
        get(),
        options?.repoId,
        repoPath,
        options?.repoOwnerExecutionHostId
      )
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

      const inFlightKey = reviewThreadInFlightKey(cacheKey, threadId)
      // Why: overlapping opposite requests can settle in either order; true keeps callers from toasting or rolling back.
      if (get().reviewThreadResolutionsInFlight[inFlightKey] !== undefined) {
        return true
      }
      set((s) => withReviewThreadInFlight(s, inFlightKey, threadId))
      try {
        const previousThreadComments =
          get().commentsCache[cacheKey]?.data?.filter((comment) => comment.threadId === threadId) ??
          []
        if (previousThreadComments.length > 0) {
          set((s) => {
            const entry = s.commentsCache[cacheKey]
            if (!entry?.data) {
              return s
            }
            return {
              commentsCache: {
                ...s.commentsCache,
                [cacheKey]: {
                  ...entry,
                  data: markPRCommentThreadResolved(entry.data, threadId, resolve)
                }
              }
            }
          })
        }

        const pendingResolution: PendingReviewThreadResolution = {
          cacheKey,
          threadId,
          resolved: resolve
        }
        pendingReviewThreadResolutions.add(pendingResolution)
        let ok = false
        try {
          const requestContext = getGitHubWorkItemRequestContext(
            get(),
            getGitHubSourceTarget(get(), repo, options?.sourceContext),
            repoId ?? repoPath,
            repoPath,
            options?.sourceContext
          )
          ok =
            requestContext.target.kind === 'environment'
              ? await callRuntimeRpc(
                  { kind: 'environment', environmentId: requestContext.target.environmentId },
                  'github.resolveReviewThread',
                  {
                    repo: requestContext.target.runtimeRepoId,
                    threadId,
                    resolve,
                    prRepo: options?.prRepo ?? null
                  },
                  { timeoutMs: 30_000 }
                )
              : await window.api.gh.resolveReviewThread({
                  repoPath,
                  repoId,
                  threadId,
                  resolve,
                  prRepo: options?.prRepo ?? null,
                  ...hostedReviewOwnerIpcArgs(options),
                  sourceContext: options?.sourceContext
                })
        } catch (err) {
          console.error('Failed to update review thread:', err)
          ok = false
        } finally {
          pendingReviewThreadResolutions.delete(pendingResolution)
        }
        if (ok) {
          inflightCommentsRequests
            .get(cacheKey)
            ?.patches.push((comments) => markPRCommentThreadResolved(comments, threadId, resolve))
        } else {
          const { readResolved } = pendingResolution
          set((s) => {
            const entry = s.commentsCache[cacheKey]
            if (!entry?.data) {
              return s
            }
            return {
              commentsCache: {
                ...s.commentsCache,
                [cacheKey]: {
                  ...entry,
                  data:
                    readResolved === undefined
                      ? restorePRCommentThreadSnapshot(entry.data, previousThreadComments)
                      : markPRCommentThreadResolved(entry.data, threadId, readResolved)
                }
              }
            }
          })
        }
        return ok
      } finally {
        set((s) => withReviewThreadInFlight(s, inFlightKey, null))
      }
    } catch {
      return false
    }
  }
})
