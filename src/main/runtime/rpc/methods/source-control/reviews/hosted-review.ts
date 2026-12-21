import { readTaskFolderReview } from '../../../../../source-control/task-folder-review'
import { getLocalProjectWorktreeGitOptions } from '../../../../../workspaces/execution-host/project-runtime-git-options'
import { defineMethod } from '../../../core'
import { supportsHostedReviewCreation } from '../../../../../../shared/source-control/hosted-review/hosted-review-creation-providers'
import { UNSUPPORTED_HOSTED_REVIEW_PROVIDER } from '../../../../../source-control/hosted-review-creation-blocking'
import {
  GitCodeConnection,
  HostedReviewCreate,
  HostedReviewCreationEligibility,
  HostedReviewDetectProvider,
  HostedReviewForBranch
} from '../../../../../../shared/rpc-contract/source-control/hosted-review-params'

export const HOSTED_REVIEW_METHODS = [
  defineMethod({
    name: 'gitcode.testConnection',
    permission: 'workspace',
    share: 'not-shared',
    params: GitCodeConnection,
    handler: async ({ repoId }, { runtime }) => {
      const repo = repoId ? runtime.listRepos().find((item) => item.id === repoId) : undefined
      if (repoId && !repo) {
        throw new Error('Repository unavailable on this host')
      }
      return (await import('../../../../../gitcode/connection-status')).gitCodeConnectionStatus(
        repo,
        repo ? getLocalProjectWorktreeGitOptions(runtime.requireStore(), repo) : undefined
      )
    }
  }),
  defineMethod({
    name: 'hostedReview.detectProvider',
    permission: 'workspace',
    share: 'not-shared',
    params: HostedReviewDetectProvider,
    handler: async (params, { runtime }) => runtime.detectHostedReviewProvider(params.repo)
  }),
  defineMethod({
    name: 'hostedReview.forBranch',
    permission: 'workspace',
    share: 'not-shared',
    params: HostedReviewForBranch,
    handler: async (params, { runtime }) => {
      if (params.taskFolderWorktreeId) {
        return readTaskFolderReview(runtime.requireStore(), params.taskFolderWorktreeId, {
          ...params,
          repoPath: params.repo
        })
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
        ...(params.linkedGitCodePRUrl ? { linkedGitCodePRUrl: params.linkedGitCodePRUrl } : {}),
        linkedGitHubPR: params.linkedGitHubPR ?? null,
        ...(fallbackGitHubPR !== null ? { fallbackGitHubPR } : {}),
        linkedGitLabMR: params.linkedGitLabMR ?? null,
        linkedBitbucketPR: params.linkedBitbucketPR ?? null,
        linkedAzureDevOpsPR: params.linkedAzureDevOpsPR ?? null,
        linkedGiteaPR: params.linkedGiteaPR ?? null
      })
    }
  }),
  defineMethod({
    name: 'hostedReview.getCreationEligibility',
    permission: 'workspace',
    share: 'not-shared',
    params: HostedReviewCreationEligibility,
    handler: async (params, { runtime }) => {
      const fallbackGitHubPR =
        params.linkedGitHubPR == null ? (params.fallbackGitHubPR ?? null) : null
      return runtime.getHostedReviewCreationEligibility({
        repoSelector: params.repo,
        worktreeSelector: params.worktree,
        repositoryRoute: params.repositoryRoute,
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
        ...(params.linkedGitCodePRUrl ? { linkedGitCodePRUrl: params.linkedGitCodePRUrl } : {}),
        currentHeadOid: params.currentHeadOid ?? null,
        wakeWslDistro: params.wakeWslDistro
      })
    }
  }),
  defineMethod({
    name: 'hostedReview.create',
    permission: 'workspace',
    share: 'not-shared',
    params: HostedReviewCreate,
    handler: async (params, { runtime }) => {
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
        repositoryRoute: params.repositoryRoute,
        ...(params.linkedGitCodePRUrl ? { linkedGitCodePRUrl: params.linkedGitCodePRUrl } : {})
      })
    }
  }),
  defineMethod({
    name: 'hostedReview.createStacked',
    permission: 'workspace',
    share: 'not-shared',
    params: HostedReviewCreate,
    handler: async (params, { runtime }) => {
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
        useTemplate: params.useTemplate
      })
    }
  })
]
