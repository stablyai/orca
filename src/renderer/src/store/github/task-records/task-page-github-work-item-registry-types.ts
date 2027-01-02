import type { GitHubAssignableUser } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { TaskCreatedIssueFilterMatchInput } from '#shared/work-items/task-created-issue-filter-match'

export type TaskPageGitHubListFamily = 'assignees' | 'reviewRequests'
export type TaskPageGitHubMutationKey = {
  sourceScope: string | null
  repoId: string
  itemId: string
  opKey: string
}
export type PendingListOp = {
  family: TaskPageGitHubListFamily
  kind: 'add' | 'remove'
  logins: string[]
  users?: GitHubAssignableUser[]
}
export type PendingOp = {
  settleAccepted?: (success: boolean) => GitHubWorkItem
  generation: number
  key: TaskPageGitHubMutationKey
  previous: Partial<GitHubWorkItem>
  next: Partial<GitHubWorkItem>
  listOp?: PendingListOp
  skipMeQualifiers: boolean
  startedAt: number
}
export type StickyHideEntry = {
  itemKey: string
  sourceScope: string | null
  queryKey: string
  reason: 'filter_membership'
}
export type PendingCreatedIssueEntry = {
  itemKey: string
  repoId: string
  itemId: string
  queryKey: string
  /** Stub row rendered until GitHub search returns the real item. */
  item: GitHubWorkItem
  /** What the filter check needs beyond the issue's own facts, kept so later inserts can repeat it. */
  filter: Pick<TaskCreatedIssueFilterMatchInput, 'query' | 'identityLogin' | 'body'>
  createdAt: number
}
