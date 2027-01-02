import { readTaskFolderReview } from '../../../../../source-control/task-folder-review'
import { defineMethod } from '../../../core'
import { supportsHostedReviewCreation } from '#shared/source-control/hosted-review/hosted-review-creation-providers'
import { UNSUPPORTED_HOSTED_REVIEW_PROVIDER } from '../../../../../source-control/hosted-review-creation-blocking'
import {
  HostedReviewCreate,
  HostedReviewCreationEligibility,
  HostedReviewDetectProvider,
  HostedReviewForBranch,
  HostedReviewProperties
} from '#shared/rpc-contract/source-control/hosted-review-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const HOSTED_REVIEW_METHODS = [
  defineMethod({
    name: 'hostedReview.detectProvider',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: HostedReviewDetectProvider,
    handler: async (params, { runtime }) => runtime.detectHostedReviewProvider(params.repo)
  }),
  defineMethod({
    name: 'hostedReview.forBranch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: HostedReviewForBranch,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['hostedReview.forBranch']> => {
      if (params.taskFolderWorktreeId) {
        return readTaskFolderReview(
          runtime.parts.host.requireStore(),
          params.taskFolderWorktreeId,
          {
            ...params,
            repoPath: params.repo
          }
        )
      }
      const fallbackGitHubPR =
        params.linkedGitHubPR == null ? (params.fallbackGitHubPR ?? null) : null
      return runtime.getHostedReviewForBranch({
        repoSelector: params.repo,
        branch: params.branch,
        ...(params.admissionTier ? { admissionTier: params.admissionTier } : {}),
        currentHeadOid: params.currentHeadOid ?? null,
        ...(params.active === true ? { active: true } : {}),
        ...(params.force === true ? { force: true } : {}),
        ...(params.userRefresh === true ? { userRefresh: true } : {}),
        ...(params.reportReadOutcome === true ? { reportReadOutcome: true } : {}),
        linkedGitHubPR: params.linkedGitHubPR ?? null,
        ...(fallbackGitHubPR !== null ? { fallbackGitHubPR } : {}),
        linkedGitLabMR: params.linkedGitLabMR ?? null,
        linkedBitbucketPR: params.linkedBitbucketPR ?? null,
        linkedAzureDevOpsPR: params.linkedAzureDevOpsPR ?? null,
        linkedGiteaPR: params.linkedGiteaPR ?? null,
        ...(params.wakeWslDistro === true ? { wakeWslDistro: true } : {})
      })
    }
  }),
  defineMethod({
    name: 'hostedReview.properties',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: HostedReviewProperties,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.hostedReviews.getHostedReviewProperties(params)
  }),
  // Lazy and separate from the properties read: the picker loads choices only when it opens.
  defineMethod({
    name: 'hostedReview.labelCandidates',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: HostedReviewProperties,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.hostedReviews.getHostedReviewLabelCandidates(params)
  }),
  defineMethod({
    name: 'hostedReview.reviewerCandidates',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: HostedReviewProperties,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.hostedReviews.getHostedReviewReviewerCandidates(params)
  }),
  defineMethod({
    name: 'hostedReview.getCreationEligibility',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: HostedReviewCreationEligibility,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['hostedReview.getCreationEligibility']> => {
      const fallbackGitHubPR =
        params.linkedGitHubPR == null ? (params.fallbackGitHubPR ?? null) : null
      return runtime.getHostedReviewCreationEligibility({
        repoSelector: params.repo,
        worktreeSelector: params.worktree,
        branch: params.branch,
        base: params.base ?? null,
        hasUncommittedChanges: params.hasUncommittedChanges,
        hasUpstream: params.hasUpstream,
        ahead: params.ahead,
        behind: params.behind,
        linkedGitHubPR: params.linkedGitHubPR ?? null,
        ...(fallbackGitHubPR !== null ? { fallbackGitHubPR } : {}),
        linkedGitLabMR: params.linkedGitLabMR ?? null,
        linkedBitbucketPR: params.linkedBitbucketPR ?? null,
        linkedAzureDevOpsPR: params.linkedAzureDevOpsPR ?? null,
        linkedGiteaPR: params.linkedGiteaPR ?? null,
        currentHeadOid: params.currentHeadOid ?? null,
        wakeWslDistro: params.wakeWslDistro,
        sendsTargetRepo: params.sendsTargetRepo,
        includeTemplate: params.includeTemplate
      })
    }
  }),
  defineMethod({
    name: 'hostedReview.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: HostedReviewCreate,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['hostedReview.create']> => {
      // Refuse an unknown host-issued provider token here; schema rejection would be unreadable to the client.
      if (!supportsHostedReviewCreation(params.provider)) {
        return UNSUPPORTED_HOSTED_REVIEW_PROVIDER
      }
      return runtime.createHostedReview({
        repoSelector: params.repo,
        worktreeSelector: params.worktree,
        provider: params.provider,
        base: params.base,
        head: params.head,
        title: params.title,
        body: params.body,
        draft: params.draft,
        useTemplate: params.useTemplate,
        targetRepo: params.targetRepo
      })
    }
  }),
  defineMethod({
    name: 'hostedReview.createStacked',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: HostedReviewCreate,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['hostedReview.createStacked']> => {
      if (!supportsHostedReviewCreation(params.provider)) {
        return UNSUPPORTED_HOSTED_REVIEW_PROVIDER
      }
      return runtime.createStackedHostedReview({
        repoSelector: params.repo,
        worktreeSelector: params.worktree,
        provider: params.provider,
        base: params.base,
        head: params.head,
        title: params.title,
        body: params.body,
        draft: params.draft,
        useTemplate: params.useTemplate,
        targetRepo: params.targetRepo
      })
    }
  })
]
