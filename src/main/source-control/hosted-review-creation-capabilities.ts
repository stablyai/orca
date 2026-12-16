import type { HostedReviewCreationEligibilityArgs } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import { getRepoSlug } from '../github/client/fetch/repo-slug-upstream'
import { isDefaultGitHubHost } from '../../shared/github/repositories/repository-identity-key'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { HostedReviewExecutionOptions } from './hosted-review-git-options'

// Ignore legacy wire connectionId; only the resolved execution host authorizes routing.
export type HostedReviewCreationEligibilityInput = Omit<
  HostedReviewCreationEligibilityArgs,
  'connectionId'
> & {
  executionHostId: ExecutionHostId
  // Create enforces submitted base; renderer preview may correct a local-only parent.
  enforceBaseOnRemote?: boolean
} & HostedReviewExecutionOptions

export async function supportsStackedCreation(
  provider: string,
  args: { repoPath: string; executionHostId: ExecutionHostId } & HostedReviewExecutionOptions,
  connectionId: string | null
): Promise<boolean> {
  const repository =
    provider === 'github'
      ? await getRepoSlug(args.repoPath, connectionId, args).catch(() => null)
      : null
  return Boolean(repository && isDefaultGitHubHost(repository.host))
}
