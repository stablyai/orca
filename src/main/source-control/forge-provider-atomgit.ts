import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  HostedReviewInfo
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { mapAtomGitReview } from './forge-review-mappers'
import type {
  ForgeProvider,
  ForgeProviderRepositoryContext,
  ForgeReviewByNumberInput,
  ForgeReviewForBranchInput
} from './forge-provider'
import {
  hasHostedReviewLocalGitOptions,
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from './hosted-review-git-options'
import { hostedReviewSshConnectionId } from './hosted-review-execution-host'

/** Forge CLIs/API clients run here; only their Git reads route to SSH. */
function forgeConnectionId(context: ForgeProviderRepositoryContext): string | null {
  return hostedReviewSshConnectionId(context.executionHostId)
}

function hostedReviewExecutionArgs(
  options: HostedReviewExecutionOptions
): [] | [HostedReviewExecutionOptions] {
  return hasHostedReviewLocalGitOptions(options)
    ? [{ localGitExecOptions: getHostedReviewLocalGitOptions(options) }]
    : []
}

export const atomGitForgeProvider = {
  id: 'atomgit',
  supportsReviewCreation: true,
  resolveRepository: async (context) =>
    (await import('../atomgit/client')).getAtomGitRepoSlug(
      context.repoPath,
      forgeConnectionId(context),
      ...hostedReviewExecutionArgs(context)
    ),
  async getReviewForBranch(input: ForgeReviewForBranchInput): Promise<HostedReviewInfo | null> {
    // Lookup failure is unavailable, never proof no review exists.
    const { getAtomGitPullRequestForBranchOrThrow } = await import('../atomgit/client')
    const pr = await getAtomGitPullRequestForBranchOrThrow(
      input.repoPath,
      input.branch,
      input.linkedReviewNumber ?? null,
      forgeConnectionId(input),
      { ...hostedReviewExecutionArgs(input)[0], creationBaseBranch: input.creationBaseBranch }
    )
    return pr ? mapAtomGitReview(pr) : null
  },
  async getReviewByNumber(input: ForgeReviewByNumberInput): Promise<HostedReviewInfo | null> {
    const { getAtomGitPullRequest } = await import('../atomgit/client')
    const pr = await getAtomGitPullRequest(
      input.repoPath,
      input.number,
      forgeConnectionId(input),
      ...hostedReviewExecutionArgs(input)
    )
    return pr ? mapAtomGitReview(pr) : null
  },
  createReview: async (
    repoPath: string,
    input: CreateHostedReviewInput,
    executionHostId: ExecutionHostId,
    options?: HostedReviewExecutionOptions
  ): Promise<CreateHostedReviewResult> =>
    (await import('../atomgit/pull-request-creation')).createAtomGitPullRequest(
      repoPath,
      input,
      executionHostId,
      options
    )
} satisfies ForgeProvider
