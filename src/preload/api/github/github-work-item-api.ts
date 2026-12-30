import type { GitHubPreviewRefused } from '../../../shared/github/work-items/work-item-preview-refusal'
import type { GhAccountBinding } from '../../../shared/github/accounts/account-binding'
import type {
  GetProjectViewTableResult,
  GitHubProjectCommentMutationResult,
  GitHubProjectMutationResult,
  ListAccessibleProjectsResult,
  ListAssignableUsersBySlugResult,
  ListIssueTypesBySlugResult,
  ListLabelsBySlugResult,
  ListProjectViewsResult,
  ProjectWorkItemDetailsBySlugResult,
  ResolveProjectRefResult
} from '../../../shared/github/projects/project-result-types'
import type {
  AddIssueCommentBySlugArgs,
  ClearProjectItemFieldArgs,
  DeleteIssueCommentBySlugArgs,
  GetProjectViewTableArgs,
  ListAccessibleProjectsArgs,
  ListAssignableUsersBySlugArgs,
  ListIssueTypesBySlugArgs,
  ListLabelsBySlugArgs,
  ListProjectViewsArgs,
  ProjectWorkItemDetailsBySlugArgs,
  ResolveProjectRefArgs,
  UpdateIssueBySlugArgs,
  UpdateIssueCommentBySlugArgs,
  UpdateIssueTypeBySlugArgs,
  UpdateProjectItemFieldArgs,
  UpdatePullRequestBySlugArgs
} from '../../../shared/github/projects/project-request-types'
import type { TaskSourceContext } from '../../../shared/work-items/task-source-context'
import type { GitHubCommentResult } from '../../../shared/github/comments/comment-types'
import type {
  GitHubAssignableUser,
  IssueInfo
} from '../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails,
  ListWorkItemsResult
} from '../../../shared/github/work-items/work-item-types'
import type { GitHubLabelListItem } from '../../../shared/github/work-items/label-colors'
import type {
  ListViewerPullRequestsArgs,
  ViewerPullRequestsResult
} from '../../../shared/github/work-items/viewer-pull-requests'
import type {
  GitHubCreateIssueResult,
  GitHubIssueUpdate,
  GitHubIssueUpdateResult
} from '../../../shared/work-items/issue-mutation-types'

export type GitHubRepoSelectorArgs = {
  repoOwnerExecutionHostId?: string
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
}

export type GithubWorkItemApi = {
  issue: (args: {
    repoPath: string
    repoId?: string
    repoOwnerExecutionHostId?: string
    sourceContext?: TaskSourceContext | null
    number: number
    ownerRepo?: GitHubOwnerRepo
  }) => Promise<IssueInfo | null>
  workItem: (args: {
    repoPath: string
    repoId?: string
    sourceContext?: TaskSourceContext | null
    number: number
    type?: 'issue' | 'pr'
    /** A submit, pasted link or Refresh may start a stopped WSL distro. */
    wakeWslDistro?: boolean
  }) => Promise<Omit<GitHubWorkItem, 'repoId'> | null>
  workItemByOwnerRepo: (args: {
    repoPath: string
    repoId?: string
    sourceContext?: TaskSourceContext | null
    owner: string
    repo: string
    host?: string
    number: number
    type: 'issue' | 'pr'
    preview?: boolean
    speculative?: boolean
    omitMergeSettings?: boolean
    wakeWslDistro?: boolean
  }) => Promise<Omit<GitHubWorkItem, 'repoId'> | GitHubPreviewRefused | null>
  workItemDetails: (
    args: GitHubRepoSelectorArgs & {
      expectedGhAccount?: GhAccountBinding | null
      number: number
      type?: 'issue' | 'pr'
      ownerRepo?: GitHubOwnerRepo
      canonical?: boolean
      /** A dialog opened by a click, Retry or Refresh may start a stopped WSL distro. */
      wakeWslDistro?: boolean
    }
  ) => Promise<GitHubWorkItemDetails | null>
  notifyWorkItemMutated: (args: {
    repoPath: string
    repoId?: string
    type: 'issue' | 'pr'
    number: number
  }) => Promise<boolean>
  listIssues: (args: { repoPath: string; repoId?: string; limit?: number }) => Promise<IssueInfo[]>
  createIssue: (args: {
    repoPath: string
    repoId?: string
    sourceContext?: TaskSourceContext | null
    title: string
    body: string
    labels?: string[]
    assignees?: string[]
  }) => Promise<GitHubCreateIssueResult>
  countWorkItems: (args: {
    repoPath: string
    repoId?: string
    query?: string
    wakeWslDistro?: boolean
  }) => Promise<number>
  listWorkItems: (args: {
    repoPath: string
    repoId?: string
    limit?: number
    query?: string
    page?: number
    skipExhausted?: boolean
    noCache?: boolean
    wakeWslDistro?: boolean
  }) => Promise<ListWorkItemsResult<Omit<GitHubWorkItem, 'repoId'>>>
  listViewerPullRequests: (args: ListViewerPullRequestsArgs) => Promise<ViewerPullRequestsResult>
  updateIssue: (
    args: GitHubRepoSelectorArgs & {
      number: number
      updates: GitHubIssueUpdate
      ownerRepo?: GitHubOwnerRepo
    }
  ) => Promise<GitHubIssueUpdateResult>
  addIssueComment: (
    args: GitHubRepoSelectorArgs & {
      number: number
      body: string
      /** Keep PR and issue cache invalidation separate when their numbers match. */
      type?: 'issue' | 'pr'
      prRepo?: GitHubOwnerRepo | null
    }
  ) => Promise<GitHubCommentResult>
  listLabels: (args: {
    expectedGhAccount?: GhAccountBinding | null
    repoPath: string
    repoId?: string
    sourceContext?: TaskSourceContext | null
    ownerRepo?: GitHubOwnerRepo
    includeColors?: boolean
    /** A user act (a picker opened by a click, Retry) may start a stopped WSL distro. */
    wakeWslDistro?: boolean
  }) => Promise<GitHubLabelListItem[]>
  listAssignableUsers: (args: {
    expectedGhAccount?: GhAccountBinding | null
    repoPath: string
    repoId?: string
    sourceContext?: TaskSourceContext | null
    ownerRepo?: GitHubOwnerRepo
    wakeWslDistro?: boolean
  }) => Promise<GitHubAssignableUser[]>
  /** Invalidate work-item caches across windows after local mutations. */
  onWorkItemMutated: (
    callback: (payload: {
      repoPath: string
      repoId?: string
      type: 'issue' | 'pr'
      number: number
    }) => void
  ) => () => void
  listAccessibleProjects: (
    args?: ListAccessibleProjectsArgs
  ) => Promise<ListAccessibleProjectsResult>
  resolveProjectRef: (args: ResolveProjectRefArgs) => Promise<ResolveProjectRefResult>
  listProjectViews: (args: ListProjectViewsArgs) => Promise<ListProjectViewsResult>
  getProjectViewTable: (args: GetProjectViewTableArgs) => Promise<GetProjectViewTableResult>
  projectWorkItemDetailsBySlug: (
    args: ProjectWorkItemDetailsBySlugArgs
  ) => Promise<ProjectWorkItemDetailsBySlugResult>
  updateProjectItemField: (args: UpdateProjectItemFieldArgs) => Promise<GitHubProjectMutationResult>
  clearProjectItemField: (args: ClearProjectItemFieldArgs) => Promise<GitHubProjectMutationResult>
  updateIssueBySlug: (args: UpdateIssueBySlugArgs) => Promise<GitHubProjectMutationResult>
  updatePullRequestBySlug: (
    args: UpdatePullRequestBySlugArgs
  ) => Promise<GitHubProjectMutationResult>
  addIssueCommentBySlug: (
    args: AddIssueCommentBySlugArgs
  ) => Promise<GitHubProjectCommentMutationResult>
  updateIssueCommentBySlug: (
    args: UpdateIssueCommentBySlugArgs
  ) => Promise<GitHubProjectMutationResult>
  deleteIssueCommentBySlug: (
    args: DeleteIssueCommentBySlugArgs
  ) => Promise<GitHubProjectMutationResult>
  listLabelsBySlug: (args: ListLabelsBySlugArgs) => Promise<ListLabelsBySlugResult>
  listAssignableUsersBySlug: (
    args: ListAssignableUsersBySlugArgs
  ) => Promise<ListAssignableUsersBySlugResult>
  listIssueTypesBySlug: (args: ListIssueTypesBySlugArgs) => Promise<ListIssueTypesBySlugResult>
  updateIssueTypeBySlug: (args: UpdateIssueTypeBySlugArgs) => Promise<GitHubProjectMutationResult>
}
