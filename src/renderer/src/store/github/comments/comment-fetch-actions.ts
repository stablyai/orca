import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { PRComment } from '#shared/github/comments/comment-types'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { prCommentsCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import { isFresh, withBoundedCacheEntry } from '../cache/cache-policy'
import {
  type InflightComments,
  inflightCommentsRequests,
  nextProviderRequestId,
  ownsInflightRequest,
  pendingPRCommentReactions,
  pendingReviewThreadResolutions,
  type PRCommentReactionChange
} from '../requests/request-coordination'
import { mergePRCommentIntoList } from './pr-comment-cache'
import { keepKnownReviewThreads } from '#shared/github/comments/keep-known-review-threads'
import { setReactionOnSubject } from '@/lib/source-control/review/comments/pr-comment-reactions'
import { markPRCommentThreadResolved } from '@/lib/source-control/review/comments/pr-comment-thread-resolution'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { hostedReviewOwnerIpcArgs } from '../../slices/hosted-review/hosted-review-cache-state'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

import { isWslDistroNotRunningRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
export const createCommentFetchActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'fetchPRComments' | 'readPRComments'> => {
  const readPRComments: GitHubSlice['readPRComments'] = async (repoPath, prNumber, options) => {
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
    const cached = get().commentsCache[cacheKey]
    const force = Boolean(options?.force) || options?.userRefresh === true
    const inflightRequest = inflightCommentsRequests.get(cacheKey)
    // An explicit refresh replaces a read begun before it; ordinary reads join an in-flight read first.
    if (inflightRequest && !options?.userRefresh) {
      return inflightRequest.promise
    }
    if (!force && isFresh(cached)) {
      return cached.data ?? null
    }

    const requestId = nextProviderRequestId()
    // Carry the replaced read's local posts as they are now: its reply will no longer publish them.
    const postedComments = (inflightRequest?.patches ?? []).reduce<PRComment[]>(
      (posts, patch) => patch(posts),
      [...(inflightRequest?.postedComments ?? [])]
    )
    const savedReactions: PRCommentReactionChange[] = [...(inflightRequest?.savedReactions ?? [])]
    const patches: InflightComments['patches'] = []
    const read: Omit<InflightComments, 'promise'> = {
      requestId,
      postedComments,
      savedReactions,
      patches
    }
    // A late reply shows the saved list instead. If that was cleared since, the newer answer may
    // lack later changes, so read again.
    const readReplacement = async (): Promise<PRComment[] | null> => {
      const saved = (): PRComment[] | null => get().commentsCache[cacheKey]?.data ?? null
      if (saved() || !(await read.replacedBy)) {
        return saved()
      }
      return (
        saved() ??
        readPRComments(repoPath, prNumber, { ...options, force: true, userRefresh: false })
      )
    }
    const request = (async () => {
      try {
        const requestContext = getGitHubWorkItemRequestContext(
          get(),
          getGitHubSourceTarget(get(), repo, options?.sourceContext),
          repoId ?? repoPath,
          repoPath,
          options?.sourceContext
        )
        const ownReply =
          requestContext.target.kind === 'environment'
            ? callRuntimeRpc(
                { kind: 'environment', environmentId: requestContext.target.environmentId },
                'github.prComments',
                {
                  repo: requestContext.target.runtimeRepoId,
                  prNumber,
                  prRepo: options?.prRepo ?? null,
                  noCache: force,
                  ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
                },
                { timeoutMs: 30_000 }
              )
            : window.api.gh.prComments({
                repoPath,
                repoId,
                prNumber,
                prRepo: options?.prRepo ?? null,
                noCache: force,
                ...hostedReviewOwnerIpcArgs(options),
                sourceContext: options?.sourceContext,
                ...(options?.wakeWslDistro ? { wakeWslDistro: true } : {})
              })
        // If this read fails, the read it replaced still lands its answer, which is newer than the cache.
        read.reply = ownReply.catch(async (err: unknown) => {
          if (!inflightRequest?.reply) {
            throw err
          }
          const olderReply = await inflightRequest.reply.catch(() => {
            throw err
          })
          // Only the older answer lacks these: this read began after they were saved.
          patches.unshift(...inflightRequest.patches)
          return olderReply
        })
        let comments = await read.reply
        if (!ownsInflightRequest(inflightCommentsRequests, cacheKey, requestId)) {
          return await readReplacement()
        }
        const readThreadIds = new Set(comments.map((comment) => comment.threadId))
        comments = keepKnownReviewThreads(comments, get().commentsCache[cacheKey]?.data ?? [])
        if (postedComments.length > 0) {
          const currentById = new Map(
            (get().commentsCache[cacheKey]?.data ?? []).map((comment) => [comment.id, comment])
          )
          for (const posted of postedComments) {
            comments = mergePRCommentIntoList(comments, currentById.get(posted.id) ?? posted)
          }
        }
        const pendingReactions = [...pendingPRCommentReactions].filter(
          (reaction) => reaction.cacheKey === cacheKey
        )
        for (const { reactionSubjectId, content, reacted } of [
          ...savedReactions,
          ...pendingReactions
        ]) {
          comments = setReactionOnSubject(comments, reactionSubjectId, content, reacted)
        }
        for (const patch of patches) {
          comments = patch(comments)
        }
        for (const pending of pendingReviewThreadResolutions) {
          if (pending.cacheKey === cacheKey) {
            if (readThreadIds.has(pending.threadId)) {
              pending.readResolved = comments.find(
                (comment) => comment.threadId === pending.threadId
              )?.isResolved
            }
            comments = markPRCommentThreadResolved(comments, pending.threadId, pending.resolved)
          }
        }
        set((s) => ({
          commentsCache: withBoundedCacheEntry(s.commentsCache, cacheKey, {
            data: comments,
            fetchedAt: Date.now()
          })
        }))
        return comments
      } catch (err) {
        if (read.replacedBy) {
          return await readReplacement()
        }
        const cachedComments = get().commentsCache[cacheKey]?.data
        // A stopped distro is no empty thread: with nothing cached, the panel shows its Refresh state.
        if (isWslDistroNotRunningRefusal(err) && !cachedComments) {
          throw err
        }
        console.error('Failed to fetch PR comments:', err)
        return cachedComments ?? null
      } finally {
        if (ownsInflightRequest(inflightCommentsRequests, cacheKey, requestId)) {
          inflightCommentsRequests.delete(cacheKey)
        }
      }
    })()

    if (inflightRequest) {
      inflightRequest.replacedBy = request
    }
    inflightCommentsRequests.set(cacheKey, Object.assign(read, { promise: request }))
    return request
  }
  return {
    readPRComments,
    fetchPRComments: async (...args) => (await readPRComments(...args)) ?? []
  }
}
