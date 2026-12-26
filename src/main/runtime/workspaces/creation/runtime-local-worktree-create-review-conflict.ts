import type { Repo } from '../../../../shared/repository/repo-types'
import { getLocalGitHubPrForBranch } from '../../../github/client/lookup/local-worktree-branch-pr'
import type { HostedReviewExecutionOptions } from '../../../source-control/hosted-review-git-options'
import {
  getSelectedReviewBranch,
  isMatchingSelectedGitHubPr
} from '../../../workspaces/creation/selected-review-branch'
import { getSelectedHostedReviewForBranch } from '../../../workspaces/creation/worktree-create-branch'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

export async function matchesSelectedReviewRemoteConflict(args: {
  request: RuntimeManagedWorktreeCreateArgs
  repo: Repo
  branchName: string
  localWorktreeGitOptions: { wslDistro?: string }
  hostedReviewExecutionContext?: HostedReviewExecutionOptions
}): Promise<boolean> {
  const selectedReview = getSelectedReviewBranch(args.request)
  if (selectedReview?.provider === 'github') {
    const existingPR = await getLocalGitHubPrForBranch(
      args.repo.path,
      args.branchName,
      args.localWorktreeGitOptions,
      {
        number: selectedReview.number,
        request: args.request,
        preference: args.repo.issueSourcePreference
      }
    ).catch(() => null)
    return isMatchingSelectedGitHubPr(existingPR, args.request, args.branchName)
  }
  if (!selectedReview) {
    return false
  }
  const review = await getSelectedHostedReviewForBranch(
    args.repo,
    args.branchName,
    args.request,
    args.hostedReviewExecutionContext ?? {}
  ).catch(() => null)
  return review?.matchesSelected === true
}
