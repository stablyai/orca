import { defineMethod } from '../../../core'
import { hostQualifiedRepoSelector } from '../../../../workspaces/catalog/runtime-repo-selector'
import {
  GitHubRepoIssueSource,
  RepoLabelsParams,
  RepoIdentityRead,
  RepoWithGitHubAccountExpectation
} from '../../../../../../shared/rpc-contract/github/github-repo-target-params'
import {
  IssuesList,
  RateLimit,
  WorkItem,
  WorkItemByOwnerRepo,
  WorkItemDetails,
  ViewerPullRequestsList,
  WorkItemsCount,
  WorkItemsList,
  WorkItemsListBatch
} from '../../../../../../shared/rpc-contract/github/github-repo-work-item-params'

export const GITHUB_REPO_WORK_ITEM_METHODS = [
  defineMethod({
    name: 'github.repoSlug',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoIdentityRead,
    handler: async (params, { runtime }) =>
      runtime.getRepoSlug(params.repo, { wakeWslDistro: params.wakeWslDistro })
  }),
  defineMethod({
    name: 'github.repoUpstream',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoIdentityRead,
    handler: async (params, { runtime }) =>
      runtime.getRepoUpstream(params.repo, { wakeWslDistro: params.wakeWslDistro })
  }),
  defineMethod({
    name: 'github.repoIssueSource',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GitHubRepoIssueSource,
    handler: async (params, { runtime }) =>
      runtime.getRepoIssueSource(
        hostQualifiedRepoSelector(params.repo, params.repoHostId),
        params.preference
      )
  }),
  defineMethod({
    name: 'github.rateLimit',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RateLimit,
    handler: async (params, { runtime }) => runtime.getGitHubRateLimit(params)
  }),
  defineMethod({
    name: 'github.listWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemsList,
    handler: async (params, { runtime }) =>
      runtime.listRepoWorkItems(
        params.repo,
        params.limit,
        params.query,
        params.page,
        params.noCache,
        { wakeWslDistro: params.wakeWslDistro, skipExhausted: params.skipExhausted }
      )
  }),
  defineMethod({
    name: 'github.listWorkItemsBatch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemsListBatch,
    handler: async (params, { runtime }) =>
      runtime.listRepoWorkItemsBatch(
        params.repo,
        params.queries,
        params.limit,
        params.page,
        params.noCache,
        { wakeWslDistro: params.wakeWslDistro }
      )
  }),
  defineMethod({
    name: 'github.listViewerPullRequests',
    permission: 'workspace',
    share: 'not-shared',
    // It lists the owner's pull requests across all of their GitHub accounts, not one project's.
    callers: { phone: 'refused', teammate: 'refused' },
    params: ViewerPullRequestsList,
    handler: async (params, { runtime }) =>
      runtime.parts.commands.reviews.gitHubRepositoryQueries.listRepoViewerPullRequests(
        params.repo,
        { query: params.query, limit: params.limit, page: params.page, noCache: params.noCache },
        { wakeWslDistro: params.wakeWslDistro }
      )
  }),
  defineMethod({
    name: 'github.listIssues',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: IssuesList,
    handler: async (params, { runtime }) => runtime.listRepoIssues(params.repo, params.limit)
  }),
  defineMethod({
    name: 'github.countWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemsCount,
    handler: async (params, { runtime }) =>
      runtime.countRepoWorkItems(params.repo, params.query, {
        wakeWslDistro: params.wakeWslDistro
      })
  }),
  defineMethod({
    name: 'github.listLabels',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoLabelsParams,
    handler: async (params, { runtime }) =>
      runtime.listRepoLabels(
        params.repo,
        params.ownerRepo,
        params.expectedGhAccount,
        params.includeColors
      )
  }),
  defineMethod({
    name: 'github.listAssignableUsers',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RepoWithGitHubAccountExpectation,
    handler: async (params, { runtime }) =>
      params.expectedGhAccount !== undefined
        ? runtime.listRepoAssignableUsers(params.repo, params.ownerRepo, params.expectedGhAccount)
        : runtime.listRepoAssignableUsers(
            params.repo,
            ...(params.ownerRepo ? ([params.ownerRepo] as const) : ([] as const))
          )
  }),
  defineMethod({
    name: 'github.workItem',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItem,
    handler: async (params, { runtime }) =>
      runtime.getRepoWorkItem(params.repo, params.number, params.type)
  }),
  defineMethod({
    name: 'github.workItemByOwnerRepo',
    permission: 'workspace',
    share: 'not-shared',
    // Lets the mobile Smart picker resolve a pasted github.com URL for a different repo.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemByOwnerRepo,
    handler: async (params, { runtime }) =>
      runtime.getRepoWorkItemByOwnerRepo(
        params.repo,
        {
          owner: params.owner,
          repo: params.ownerRepo,
          ...(params.host ? { host: params.host } : {})
        },
        params.number,
        params.type,
        {
          preview: params.preview === true,
          speculative: params.speculative === true,
          omitMergeSettings: params.omitMergeSettings === true
        }
      )
  }),
  defineMethod({
    name: 'github.workItemDetails',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: WorkItemDetails,
    handler: async (params, { runtime }) => {
      if (params.expectedGhAccount !== undefined) {
        return runtime.getRepoWorkItemDetails(
          params.repo,
          params.number,
          params.type,
          params.ownerRepo,
          params.canonical,
          params.expectedGhAccount
        )
      }
      if (params.canonical !== undefined) {
        return runtime.getRepoWorkItemDetails(
          params.repo,
          params.number,
          params.type,
          params.ownerRepo,
          params.canonical
        )
      }
      if (params.ownerRepo) {
        return runtime.getRepoWorkItemDetails(
          params.repo,
          params.number,
          params.type,
          params.ownerRepo
        )
      }
      return runtime.getRepoWorkItemDetails(params.repo, params.number, params.type)
    }
  })
]
