import { getRepoSlug } from '../github/client/fetch/repo-slug-upstream'
import { isDefaultGitHubHost } from '../../shared/github/repositories/repository-identity-key'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { HostedReviewExecutionOptions } from './hosted-review-git-options'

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
