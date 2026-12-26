import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

export type TaskPageGitHubListFamily = 'assignees' | 'reviewRequests'
/** `repoId` plus the owning host; build it with taskPageGitHubRepoKey. */
export type TaskPageGitHubRepoKey = string & { readonly __taskPageGitHubRepoKey: true }
export type TaskPageGitHubMutationKey = {
  sourceScope: string | null
  repoKey: TaskPageGitHubRepoKey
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
