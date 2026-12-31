import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'

export function getGitLabHostedReviewRepoSelector(repo: Repo) {
  return {
    repoPath: repo.path,
    repoId: repo.id,
    repoOwnerExecutionHostId: getRepoExecutionHostId(repo)
  }
}

export function markGitLabHostedReviewReadyForReview(args: {
  repo: Repo
  mrNumber: number
  projectRef?: GitLabProjectRef | null
}): ReturnType<typeof window.api.gl.updateMR> {
  const selector = getGitLabHostedReviewRepoSelector(args.repo)
  return gitLabApiFor(selector).updateMR({
    ...selector,
    iid: args.mrNumber,
    projectRef: args.projectRef,
    updates: { readyForReview: true }
  })
}
