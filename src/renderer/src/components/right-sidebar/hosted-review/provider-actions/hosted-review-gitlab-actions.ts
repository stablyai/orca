import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitLabMRUpdate, GitLabProjectRef } from '#shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'

export function getGitLabHostedReviewRepoSelector(repo: Repo) {
  return {
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
  }
}

export type GitLabApprovalChange = NonNullable<GitLabMRUpdate['approval']>

function updateGitLabHostedReview(
  repo: Repo,
  mrNumber: number,
  updates: GitLabMRUpdate,
  projectRef?: GitLabProjectRef | null
): ReturnType<typeof window.api.gl.updateMR> {
  const selector = getGitLabHostedReviewRepoSelector(repo)
  return gitLabApiFor(selector).updateMR({ ...selector, iid: mrNumber, projectRef, updates })
}

export function markGitLabHostedReviewReadyForReview(args: {
  repo: Repo
  mrNumber: number
  projectRef?: GitLabProjectRef | null
}): ReturnType<typeof window.api.gl.updateMR> {
  return updateGitLabHostedReview(
    args.repo,
    args.mrNumber,
    { readyForReview: true },
    args.projectRef
  )
}

export function setGitLabHostedReviewApproval(args: {
  repo: Repo
  mrNumber: number
  approval: GitLabApprovalChange
  expectedHeadSha?: string
  projectRef?: GitLabProjectRef | null
}): ReturnType<typeof window.api.gl.updateMR> {
  return updateGitLabHostedReview(
    args.repo,
    args.mrNumber,
    { approval: args.approval, expectedHeadSha: args.expectedHeadSha },
    args.projectRef
  )
}
