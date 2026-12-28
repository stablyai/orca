import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { GitLabProjectRef } from '../../../../../../shared/gitlab/gitlab-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'

export function markGitLabHostedReviewReadyForReview(args: {
  repo: Repo
  mrNumber: number
  projectRef?: GitLabProjectRef | null
}): ReturnType<typeof window.api.gl.updateMR> {
  return gitLabApiFor({
    repoPath: args.repo.path,
    repoOwnerExecutionHostId: getRepoExecutionHostId(args.repo)
  }).updateMR({
    repoPath: args.repo.path,
    repoId: args.repo.id,
    iid: args.mrNumber,
    projectRef: args.projectRef,
    updates: { readyForReview: true }
  })
}
