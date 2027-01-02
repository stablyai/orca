import type { AppState, AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type {
  GitHubCommentResult,
  GitHubReactionContent,
  PRComment
} from '#shared/github/comments/comment-types'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { hostedReviewOwnerIpcArgs } from '../../slices/hosted-review/hosted-review-cache-state'
import { callRuntimeRpc } from '../../../runtime/rpc/calls/runtime-rpc-call'
import { callRememberedRuntimeWrite } from '../../../runtime/rpc/calls/remembered-runtime-write'
import { setReactionOnSubject } from '@/lib/source-control/review/comments/pr-comment-reactions'
import { prCommentsCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import {
  hasUsableCommentPayload,
  mergePRCommentIntoList,
  patchUncachedPostedPRComment,
  recordUncachedPostedPRComment
} from './pr-comment-cache'
import {
  inflightCommentsRequests,
  pendingPRCommentReactions
} from '../requests/request-coordination'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

function applyReactionToCommentsCaches(
  state: AppState,
  cacheKey: string,
  reactionSubjectId: string,
  content: GitHubReactionContent,
  viewerReacted: boolean
): Partial<AppState> | AppState {
  const entry = state.commentsCache[cacheKey]
  if (entry?.data) {
    return {
      commentsCache: {
        ...state.commentsCache,
        [cacheKey]: {
          ...entry,
          data: setReactionOnSubject(entry.data, reactionSubjectId, content, viewerReacted)
        }
      }
    }
  }
  const nextUncached = patchUncachedPostedPRComment(
    state.uncachedPostedPRComments,
    cacheKey,
    (entries) => setReactionOnSubject(entries, reactionSubjectId, content, viewerReacted)
  )
  return nextUncached === state.uncachedPostedPRComments
    ? state
    : { uncachedPostedPRComments: nextUncached }
}

export const createCommentMutationActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'addPRReviewCommentReply' | 'setPRCommentReaction'> => ({
  addPRReviewCommentReply: async (repoPath, prNumber, commentId, body, options) => {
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
      const requestContext = getGitHubWorkItemRequestContext(
        get(),
        getGitHubSourceTarget(get(), repo, options?.sourceContext),
        repoId ?? repoPath,
        repoPath,
        options?.sourceContext
      )
      const result: GitHubCommentResult =
        requestContext.target.kind === 'environment'
          ? await callRememberedRuntimeWrite(
              { kind: 'environment', environmentId: requestContext.target.environmentId },
              'github.addPRReviewCommentReply',
              {
                repo: requestContext.target.runtimeRepoId,
                prNumber,
                commentId,
                body,
                threadId: options?.threadId,
                path: options?.path,
                line: options?.line,
                prRepo: options?.prRepo ?? null
              },
              { timeoutMs: 30_000 }
            )
          : await window.api.gh.addPRReviewCommentReply({
              repoPath,
              repoId,
              prNumber,
              commentId,
              body,
              threadId: options?.threadId,
              path: options?.path,
              line: options?.line,
              prRepo: options?.prRepo ?? null,
              ...hostedReviewOwnerIpcArgs(options),
              sourceContext: options?.sourceContext
            })
      if (!hasUsableCommentPayload(result)) {
        return result.ok
          ? {
              ok: false,
              error: translate(
                'auto.store.slices.github.f129c42773',
                'GitHub did not return the new comment.'
              )
            }
          : result
      }
      const comment: PRComment = {
        ...result.comment,
        threadId: result.comment.threadId ?? options?.threadId,
        path: result.comment.path ?? options?.path,
        line: result.comment.line ?? options?.line
      }
      set((s) => {
        const entry = s.commentsCache[cacheKey]
        // Never create a partial cache entry when no full list is loaded.
        if (!entry?.data) {
          return {
            uncachedPostedPRComments: recordUncachedPostedPRComment(
              s.uncachedPostedPRComments,
              cacheKey,
              comment
            )
          }
        }
        return {
          commentsCache: {
            ...s.commentsCache,
            [cacheKey]: {
              ...entry,
              data: mergePRCommentIntoList(entry.data, comment)
            }
          }
        }
      })
      inflightCommentsRequests.get(cacheKey)?.postedComments.push(comment)
      return { ok: true, comment }
    } catch (err) {
      return { ok: false, error: readIpcErrorDetail(err) ?? String(err) }
    }
  },

  setPRCommentReaction: async (
    repoPath,
    prNumber,
    reactionSubjectId,
    content,
    reacted,
    options
  ) => {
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
      const applyToCache = (viewerReacted: boolean): void => {
        set((state) =>
          applyReactionToCommentsCaches(state, cacheKey, reactionSubjectId, content, viewerReacted)
        )
      }
      applyToCache(reacted)

      const pendingReaction = { cacheKey, reactionSubjectId, content, reacted }
      pendingPRCommentReactions.add(pendingReaction)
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
                'github.setPRCommentReaction',
                {
                  repo: requestContext.target.runtimeRepoId,
                  reactionSubjectId,
                  content,
                  reacted,
                  prRepo: options?.prRepo ?? null
                },
                { timeoutMs: 30_000 }
              )
            : await window.api.gh.setPRCommentReaction({
                repoPath,
                repoId,
                reactionSubjectId,
                content,
                reacted,
                prRepo: options?.prRepo ?? null,
                ...hostedReviewOwnerIpcArgs(options),
                sourceContext: options?.sourceContext
              })
      } catch (err) {
        console.error('Failed to update PR comment reaction:', err)
      } finally {
        pendingPRCommentReactions.delete(pendingReaction)
      }
      if (ok) {
        inflightCommentsRequests
          .get(cacheKey)
          ?.savedReactions.push({ reactionSubjectId, content, reacted })
      } else {
        applyToCache(!reacted)
      }
      return ok
    } catch {
      return false
    }
  }
})
