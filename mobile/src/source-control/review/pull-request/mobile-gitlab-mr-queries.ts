import type { PRCheckDetail } from '#shared/github/checks/check-types'
import type { CheckStatus } from '#shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItemDetails } from '#shared/github/work-items/work-item-types'
import type {
  GitLabAssignableUser,
  GitLabMRApprovalState,
  GitLabProjectRef
} from '#shared/gitlab/gitlab-types'
import type { HostedReviewProvider } from '#shared/source-control/hosted-review/hosted-review-contracts'
import { defineHostQuery } from '../../../query/host-query'
import type { HostQueryParams } from '../../../query/host-query-key'
import { takeUserOpen, userOpenKey } from '../../../query/user-open-intent'
import { gitlabDetailsToSidebarDetails } from './mobile-gitlab-mr-adapter'
import {
  detectMobileHostedReviewProvider,
  fetchGitLabAssignableUsers,
  fetchGitLabMRDetails
} from './mobile-gitlab-mr-rpc'

export type GitLabMrDetailsInput = {
  iid: number
  projectHost: string | null
  projectPath: string | null
}

export type GitLabMrSidebarDetails = {
  details: GitHubWorkItemDetails
  checks: PRCheckDetail[]
  pipelineCheckStatus?: CheckStatus
  approvalState: GitLabMRApprovalState | null
  reviewers: GitLabAssignableUser[]
  projectRef: GitLabProjectRef | null
}

export const NO_GITLAB_MR: GitLabMrDetailsInput = {
  iid: 0,
  projectHost: null,
  projectPath: null
}

export function gitlabProjectRefFromInput(
  input: Pick<GitLabMrDetailsInput, 'projectHost' | 'projectPath'> | null | undefined
): GitLabProjectRef | null {
  return input?.projectHost && input?.projectPath
    ? { host: input.projectHost, path: input.projectPath }
    : null
}

/** Hosted review provider for the workspace's repo, matching Desktop forge detection. */
export const hostedReviewProviderQuery = defineHostQuery({
  family: 'hostedReview.provider',
  staleTime: 30 * 60_000,
  fetch: async (client, target, _input: HostQueryParams): Promise<HostedReviewProvider> => {
    const outcome = await detectMobileHostedReviewProvider(client, target.worktree ?? '')
    if (!outcome.ok) {
      throw new Error(outcome.error)
    }
    return outcome.result
  }
})

async function fetchAdaptedGitLabMr(
  client: Parameters<typeof fetchGitLabMRDetails>[0],
  worktreeId: string,
  input: GitLabMrDetailsInput,
  includeReviewDetails: boolean,
  live: boolean
): Promise<GitLabMrSidebarDetails> {
  const projectRef = gitlabProjectRefFromInput(input)
  const outcome = await fetchGitLabMRDetails(client, worktreeId, {
    iid: input.iid,
    projectRef,
    includeReviewDetails,
    wakeWslDistro: live
  })
  if (!outcome.ok) {
    throw new Error(outcome.error)
  }
  if (!outcome.result) {
    throw new Error('Unable to load merge request details.')
  }
  const { details, checks, pipelineCheckStatus } = gitlabDetailsToSidebarDetails(outcome.result)
  return {
    details,
    checks,
    ...(pipelineCheckStatus ? { pipelineCheckStatus } : {}),
    approvalState: outcome.result.approvalState ?? null,
    reviewers: outcome.result.reviewers ?? [],
    projectRef: outcome.result.item.projectRef ?? projectRef
  }
}

// Lightweight checks + pipeline + comments query for summary views and interval polling (skips diffs/approvals/reviewers).
export const gitlabMrChecksQuery = defineHostQuery({
  family: 'gitlab.mrChecks',
  staleTime: 15_000,
  refetchOnWindowFocus: true,
  fetch: (
    client,
    target,
    input: GitLabMrDetailsInput,
    _previous,
    read
  ): Promise<GitLabMrSidebarDetails> =>
    fetchAdaptedGitLabMr(client, target.worktree ?? '', input, false, read.live)
})

// Full MR review details (approvals, reviewers, file list); revalidated on updatedAt move, refresh, or mutation.
export const gitlabMrDetailsQuery = defineHostQuery({
  family: 'gitlab.mrDetails',
  staleTime: Infinity,
  fetch: (
    client,
    target,
    input: GitLabMrDetailsInput,
    _previous,
    read
  ): Promise<GitLabMrSidebarDetails> =>
    fetchAdaptedGitLabMr(client, target.worktree ?? '', input, true, read.live)
})

export function gitlabReviewerSearchOpenKey(worktreeId: string): string {
  return userOpenKey('gitlab-reviewer-search', worktreeId)
}

export const gitlabAssignableUsersQuery = defineHostQuery({
  family: 'gitlab.assignableUsers',
  staleTime: 10 * 60_000,
  fetch: async (
    client,
    target,
    _input: HostQueryParams,
    _previous,
    read
  ): Promise<GitLabAssignableUser[]> => {
    const worktreeId = target.worktree ?? ''
    // Only the read a reviewer search starts may wake WSL; a reconnect re-read stays passive.
    const wake = takeUserOpen(gitlabReviewerSearchOpenKey(worktreeId)) || read.live
    const outcome = await fetchGitLabAssignableUsers(client, worktreeId, wake)
    if (!outcome.ok) {
      throw new Error(outcome.error)
    }
    return outcome.result
  }
})
