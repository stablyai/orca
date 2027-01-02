import type { AppStoreGet, AppStoreSet } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import type { GitHubCommentResult } from '#shared/github/comments/comment-types'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { findRepoForGitHubOwner } from '../repositories/repository-routing'
import { hostedReviewOwnerIpcArgs } from '../../slices/hosted-review/hosted-review-cache-state'
import { callRememberedRuntimeWrite } from '../../../runtime/rpc/calls/remembered-runtime-write'
import { prCommentsCacheSuffix, sourceScopedRepoCacheKey } from '../cache/cache-identity'
import {
  hasUsableCommentPayload,
  mergePRCommentIntoList,
  recordUncachedPostedPRComment
} from './pr-comment-cache'
import { inflightCommentsRequests } from '../requests/request-coordination'
import {
  getGitHubRepoSourceSettings,
  getGitHubSourceTarget,
  getGitHubWorkItemRequestContext
} from '../work-items/work-item-routing'

export const createConversationCommentActions = (
  set: AppStoreSet,
  get: AppStoreGet
): Pick<GitHubSlice, 'addPRConversationComment'> => ({
  addPRConversationComment: async (repoPath, prNumber, body, options) => {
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
              'github.addIssueComment',
              {
                repo: requestContext.target.runtimeRepoId,
                number: prNumber,
                body,
                type: 'pr',
                prRepo: options?.prRepo ?? null
              },
              { timeoutMs: 30_000 }
            )
          : await window.api.gh.addIssueComment({
              repoPath,
              repoId,
              number: prNumber,
              body,
              type: 'pr',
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
      set((s) => {
        const entry = s.commentsCache[cacheKey]
        // Never create a partial cache entry when no full list is loaded.
        if (!entry?.data) {
          return {
            uncachedPostedPRComments: recordUncachedPostedPRComment(
              s.uncachedPostedPRComments,
              cacheKey,
              result.comment
            )
          }
        }
        return {
          commentsCache: {
            ...s.commentsCache,
            [cacheKey]: {
              ...entry,
              data: mergePRCommentIntoList(entry.data, result.comment)
            }
          }
        }
      })
      inflightCommentsRequests.get(cacheKey)?.postedComments.push(result.comment)
      return result
    } catch (err) {
      return { ok: false, error: readIpcErrorDetail(err) ?? String(err) }
    }
  }
})
