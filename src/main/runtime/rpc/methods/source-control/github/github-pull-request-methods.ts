import { allowAutomaticTrackerReads } from '../../../../../../shared/privacy/privacy-policy'
import { defineMethod } from '../../../core'
import {
  PRCommentReaction,
  PrForBranch,
  PullRequest,
  PullRequestCheckDetails,
  PullRequestChecks,
  PullRequestFileContents,
  PullRequestFileViewed,
  RerunPullRequestChecks,
  ReviewThread
} from '../../../../../../shared/rpc-contract/github/github-pull-request-params'

export const GITHUB_PULL_REQUEST_METHODS = [
  defineMethod({
    name: 'github.prForBranch',
    permission: 'workspace',
    share: 'not-shared',
    params: PrForBranch,
    handler: async (params, { runtime, clientKind, signal }) => {
      if (
        params.userRefresh !== true &&
        params.reason !== 'post-push' &&
        !allowAutomaticTrackerReads(runtime.getPrivacyPolicySettings())
      ) {
        return {
          kind: 'upstream-error' as const,
          errorType: 'repo_unavailable' as const,
          message: 'Automatic review reads are paused by Privacy mode.',
          fetchedAt: Date.now()
        }
      }
      return runtime.getRepoPRForBranch(
        params.repo,
        params.branch,
        params.linkedPRNumber,
        params.fallbackPRNumber,
        params.acceptMergedFallbackPR,
        params.currentHeadOid,
        params.reason,
        params.userRefresh,
        clientKind,
        signal,
        params.acceptRevalidationOnly,
        params.selected,
        params.linkedPRUrl
      )
    }
  }),
  defineMethod({
    name: 'github.prChecks',
    permission: 'workspace',
    share: 'not-shared',
    params: PullRequestChecks,
    handler: async (params, { runtime }) => {
      if (
        params.userRefresh !== true &&
        !allowAutomaticTrackerReads(runtime.getPrivacyPolicySettings())
      ) {
        throw new Error('Automatic review reads are paused by Privacy mode.')
      }
      return runtime.getRepoPRChecks(
        params.repo,
        params.prNumber,
        params.headSha,
        params.prRepo ?? null,
        {
          noCache: params.noCache,
          ...(params.userRefresh === true ? { userRefresh: true } : {}),
          ...(params.reason !== undefined ? { reason: params.reason } : {})
        }
      )
    }
  }),
  defineMethod({
    name: 'github.prCheckDetails',
    permission: 'workspace',
    share: 'not-shared',
    params: PullRequestCheckDetails,
    handler: async (params, { runtime, signal }) =>
      runtime.getRepoPRCheckDetails(
        params.repo,
        {
          checkRunId: params.checkRunId,
          workflowRunId: params.workflowRunId,
          checkName: params.checkName,
          url: params.url,
          prRepo: params.prRepo ?? null
        },
        signal
      )
  }),
  defineMethod({
    name: 'github.rerunPRChecks',
    permission: 'workspace',
    share: 'not-shared',
    params: RerunPullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.rerunRepoPRChecks(params.repo, params.prNumber, {
        headSha: params.headSha,
        failedOnly: params.failedOnly,
        prRepo: params.prRepo ?? null
      })
  }),
  defineMethod({
    name: 'github.prComments',
    permission: 'workspace',
    share: 'not-shared',
    params: PullRequest,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRComments(params.repo, params.prNumber, params.prRepo ?? null, {
        noCache: params.noCache
      })
  }),
  defineMethod({
    name: 'github.setPRCommentReaction',
    permission: 'workspace',
    share: 'not-shared',
    params: PRCommentReaction,
    handler: async (params, { runtime }) =>
      runtime.setRepoPRCommentReaction(
        params.repo,
        params.reactionSubjectId,
        params.content,
        params.reacted,
        params.prRepo ?? null
      )
  }),
  defineMethod({
    name: 'github.prFileContents',
    permission: 'workspace',
    share: 'not-shared',
    params: PullRequestFileContents,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRFileContents(params.repo, {
        prNumber: params.prNumber,
        prRepo: params.prRepo ?? null,
        path: params.path,
        oldPath: params.oldPath,
        status: params.status,
        headSha: params.headSha,
        baseSha: params.baseSha
      })
  }),
  defineMethod({
    name: 'github.resolveReviewThread',
    permission: 'workspace',
    share: 'not-shared',
    params: ReviewThread,
    handler: async (params, { runtime }) =>
      runtime.resolveRepoReviewThread(
        params.repo,
        params.threadId,
        params.resolve,
        params.prRepo ?? null
      )
  }),
  defineMethod({
    name: 'github.setPRFileViewed',
    permission: 'workspace',
    share: 'not-shared',
    params: PullRequestFileViewed,
    handler: async (params, { runtime }) =>
      runtime.setRepoPRFileViewed(params.repo, {
        prRepo: params.prRepo ?? null,
        pullRequestId: params.pullRequestId,
        path: params.path,
        viewed: params.viewed,
        ...(params.expectedGhAccount !== undefined
          ? { expectedGhAccount: params.expectedGhAccount }
          : {})
      })
  })
]
