import { defineMethod } from '../../../core'
import { hostQualifiedRepoSelector } from '../../../../workspaces/catalog/runtime-repo-selector'
import {
  GitHubRepoIssueSource,
  RepoSelector,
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
  WorkItemsList
} from '../../../../../../shared/rpc-contract/github/github-repo-work-item-params'

export const GITHUB_REPO_WORK_ITEM_METHODS = [
  defineMethod({
    name: 'github.repoSlug',
    permission: 'workspace',
    share: 'not-shared',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.getRepoSlug(params.repo)
  }),
  defineMethod({
    name: 'github.repoUpstream',
    permission: 'workspace',
    share: 'not-shared',
    params: RepoSelector,
    handler: async (params, { runtime }) => runtime.getRepoUpstream(params.repo)
  }),
  defineMethod({
    name: 'github.repoIssueSource',
    permission: 'workspace',
    share: 'not-shared',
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
    params: RateLimit,
    handler: async (params, { runtime }) => runtime.getGitHubRateLimit(params)
  }),
  defineMethod({
    name: 'github.listWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkItemsList,
    handler: async (params, { runtime }) =>
      runtime.listRepoWorkItems(
        params.repo,
        params.limit,
        params.query,
        params.page,
        params.noCache
      )
  }),
  defineMethod({
    name: 'github.listViewerPullRequests',
    permission: 'workspace',
    share: 'not-shared',
    params: ViewerPullRequestsList,
    handler: async (params, { runtime }) =>
      runtime.listRepoViewerPullRequests(params.repo, {
        query: params.query,
        limit: params.limit,
        page: params.page,
        noCache: params.noCache
      })
  }),
  defineMethod({
    name: 'github.listIssues',
    permission: 'workspace',
    share: 'not-shared',
    params: IssuesList,
    handler: async (params, { runtime }) => runtime.listRepoIssues(params.repo, params.limit)
  }),
  defineMethod({
    name: 'github.countWorkItems',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkItemsCount,
    handler: async (params, { runtime }) => runtime.countRepoWorkItems(params.repo, params.query)
  }),
  defineMethod({
    name: 'github.listLabels',
    permission: 'workspace',
    share: 'not-shared',
    params: RepoWithGitHubAccountExpectation,
    handler: async (params, { runtime }) =>
      params.expectedGhAccount !== undefined
        ? runtime.listRepoLabels(params.repo, params.ownerRepo, params.expectedGhAccount)
        : runtime.listRepoLabels(
            params.repo,
            ...(params.ownerRepo ? ([params.ownerRepo] as const) : ([] as const))
          )
  }),
  defineMethod({
    name: 'github.listAssignableUsers',
    permission: 'workspace',
    share: 'not-shared',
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
    params: WorkItem,
    handler: async (params, { runtime }) =>
      runtime.getRepoWorkItem(params.repo, params.number, params.type)
  }),
  defineMethod({
    name: 'github.workItemByOwnerRepo',
    permission: 'workspace',
    share: 'not-shared',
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
        { preview: params.preview === true }
      )
  }),
  defineMethod({
    name: 'github.workItemDetails',
    permission: 'workspace',
    share: 'not-shared',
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
