import { AzureDevOpsRepo } from '#shared/rpc-contract/azure-devops/azure-devops-repo-params'
import {
  AzureDevOpsPr,
  AzureDevOpsPrBranch,
  AzureDevOpsPrBuild,
  AzureDevOpsPrComment,
  AzureDevOpsPrFiles,
  AzureDevOpsPrVote
} from '#shared/rpc-contract/azure-devops/azure-devops-pr-review-params'
import { defineMethod } from '../../../core'

// Calls read and write with this host owner's own Azure DevOps sign-in, so only the owner may make them.
const OWNER_ONLY_CALLERS = { phone: 'refused', teammate: 'refused' } as const

// Reads are GETs; the two writes require `confirm: true` and spend a daily budget.
export const AZURE_DEVOPS_PR_REVIEW_METHODS = [
  defineMethod({
    name: 'azureDevOps.prAwaitingReview',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsRepo,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.listAzureDevOpsPrsAwaitingReview(
        params.repo
      )
  }),
  defineMethod({
    name: 'azureDevOps.prForBranch',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPrBranch,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.listAzureDevOpsPrsForBranch(
        params.repo,
        params.branch
      )
  }),
  defineMethod({
    name: 'azureDevOps.pr',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPr,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.getAzureDevOpsPr(params.repo, params.id)
  }),
  defineMethod({
    name: 'azureDevOps.prThreads',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPr,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.listAzureDevOpsPrThreads(
        params.repo,
        params.id
      )
  }),
  defineMethod({
    name: 'azureDevOps.prChecks',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPr,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.listAzureDevOpsPrChecks(
        params.repo,
        params.id
      )
  }),
  defineMethod({
    name: 'azureDevOps.prFiles',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPrFiles,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.listAzureDevOpsPrFiles(
        params.repo,
        params.id,
        params.sinceIteration
      )
  }),
  defineMethod({
    name: 'azureDevOps.prBuild',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPrBuild,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.getAzureDevOpsPrBuild(
        params.repo,
        params.id,
        params.buildId,
        {
          logs: params.logs,
          tail: params.tail
        }
      )
  }),
  defineMethod({
    name: 'azureDevOps.prComment',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPrComment,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.addAzureDevOpsPrComment(
        params.repo,
        params.id,
        {
          body: params.body,
          threadId: params.threadId,
          filePath: params.filePath,
          line: params.line
        }
      )
  }),
  defineMethod({
    name: 'azureDevOps.prVote',
    callers: OWNER_ONLY_CALLERS,
    permission: 'workspace',
    share: 'not-shared',
    params: AzureDevOpsPrVote,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.azureDevOpsReviews.setAzureDevOpsPrVote(
        params.repo,
        params.id,
        params.vote
      )
  })
]
