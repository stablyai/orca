import { defineMethod } from '../../../core'
import {
  PRCommentReaction,
  PrForBranch,
  PullRequestCheckDetails,
  PullRequestChecks,
  PullRequestComments,
  PullRequestFileContents,
  PullRequestFileViewed,
  RerunPullRequestCheck,
  RerunPullRequestChecks,
  ReviewThread
} from '#shared/rpc-contract/github/github-pull-request-params'

export const GITHUB_PULL_REQUEST_METHODS = [
  defineMethod({
    name: 'github.prForBranch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PrForBranch,
    handler: async (params, { runtime, clientKind, signal }) =>
      runtime.getRepoPRForBranch({
        repoSelector: params.repo,
        branch: params.branch,
        linkedPRNumber: params.linkedPRNumber,
        fallbackPRNumber: params.fallbackPRNumber,
        acceptMergedFallbackPR: params.acceptMergedFallbackPR,
        currentHeadOid: params.currentHeadOid,
        reason: params.reason,
        userRefresh: params.userRefresh,
        clientKind,
        signal,
        acceptRevalidationOnly: params.acceptRevalidationOnly,
        selected: params.selected,
        linkedPRUrl: params.linkedPRUrl,
        wakeWslDistro: params.wakeWslDistro === true
      })
  }),
  defineMethod({
    name: 'github.prChecks',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRChecks(params.repo, params.prNumber, params.headSha, params.prRepo ?? null, {
        noCache: params.noCache,
        ...(params.userRefresh === true ? { userRefresh: true } : {}),
        ...(params.reason !== undefined ? { reason: params.reason } : {}),
        ...(params.wakeWslDistro === true ? { wakeWslDistro: true } : {})
      })
  }),
  defineMethod({
    name: 'github.prCheckDetails',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
        signal,
        { wakeWslDistro: params.wakeWslDistro }
      )
  }),
  defineMethod({
    name: 'github.rerunPRCheck',
    permission: 'workspace',
    share: 'not-shared',
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: RerunPullRequestCheck,
    handler: async ({ repo, ...input }, { runtime, signal }) =>
      runtime.parts.commands.reviews.gitHubReviewMutations.rerunRepoPRCheck(repo, input, signal)
  }),
  defineMethod({
    name: 'github.rerunPRChecks',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RerunPullRequestChecks,
    handler: async (params, { runtime }) =>
      runtime.rerunRepoPRChecks(params.repo, params.prNumber, {
        headSha: params.headSha,
        expectedHeadSha: params.expectedHeadSha,
        failedOnly: params.failedOnly,
        prRepo: params.prRepo ?? null
      })
  }),
  defineMethod({
    name: 'github.prComments',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: PullRequestComments,
    handler: async (params, { runtime }) =>
      runtime.getRepoPRComments(params.repo, params.prNumber, params.prRepo ?? null, {
        noCache: params.noCache,
        wakeWslDistro: params.wakeWslDistro
      })
  }),
  defineMethod({
    name: 'github.setPRCommentReaction',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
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
