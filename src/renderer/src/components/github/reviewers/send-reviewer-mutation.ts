import { getGitHubRuntimeRepoId } from '@/lib/work-items/github/github-source-runtime-context'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubRepositoryIdentity } from '../../../../../shared/github/repositories/repository-identity'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'

export type ReviewerMutationMethod = 'requestPRReviewers' | 'removePRReviewers'

/** Changes a pull request's requested reviewers on the machine that owns the repo. */
export async function sendReviewerMutation(
  method: ReviewerMutationMethod,
  {
    target,
    repoPath,
    repoId,
    sourceContext,
    prNumber,
    reviewers,
    prRepo
  }: {
    target: RuntimeClientTarget
    repoPath: string
    repoId: string
    sourceContext?: TaskSourceContext | null
    prNumber: number
    reviewers: string[]
    prRepo: GitHubRepositoryIdentity | null
  }
): Promise<{ ok: boolean; error?: string }> {
  return target.kind === 'environment'
    ? callRuntimeRpc<{ ok: boolean; error?: string }>(
        target,
        `github.${method}`,
        {
          repo: getGitHubRuntimeRepoId(sourceContext, repoId),
          prNumber,
          reviewers,
          prRepo
        },
        { timeoutMs: 30_000 }
      )
    : window.api.gh[method]({
        repoPath,
        repoId,
        sourceContext,
        prNumber,
        reviewers,
        prRepo
      })
}

/** The given logins that are currently requested, without a leading @. */
export function normalizeRemovableReviewerLogins(
  reviewersToRemove: string[],
  localReviewRequests: GitHubAssignableUser[]
): string[] {
  const requested = new Set(localReviewRequests.map((reviewer) => reviewer.login.toLowerCase()))
  return reviewersToRemove
    .map((reviewer) => reviewer.trim().replace(/^@/, ''))
    .filter((reviewer) => reviewer.length > 0 && requested.has(reviewer.toLowerCase()))
}

export function withoutReviewers(
  reviewRequests: GitHubAssignableUser[],
  logins: string[]
): GitHubAssignableUser[] {
  const removed = new Set(logins.map((login) => login.toLowerCase()))
  return reviewRequests.filter((reviewer) => !removed.has(reviewer.login.toLowerCase()))
}
