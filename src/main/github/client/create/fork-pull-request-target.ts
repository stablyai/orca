import type { GitHubRepositoryIdentity } from '../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../shared/github/repositories/repository-identity-key'
import type { HostedReviewCreationEligibility } from '../../../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  resolveGitHubRepoExecution,
  type GitHubRepoExecOptions
} from '../../repositories/github-api-repository'
import { queryGitHubForkParent } from '../fetch/repo-slug-upstream'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hostedReviewSshConnectionId } from '../../../source-control/hosted-review-execution-host'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../../../source-control/hosted-review-git-options'

type Parent = GitHubRepositoryIdentity | null | undefined
const knownParents = new Map<string, Parent>()
const slug = (repo: GitHubRepositoryIdentity): string => `${repo.owner}/${repo.repo}`

async function queryParent(
  origin: GitHubRepositoryIdentity,
  ghOptions: GitHubRepoExecOptions
): Promise<Parent> {
  const parent = await queryGitHubForkParent(origin, ghOptions).catch(() => undefined)
  knownParents.set(githubRepoIdentityKey(origin), parent)
  return parent
}

/** The `fork` a caller shows; cached because every eligibility refresh asks. */
export async function getPullRequestFork(
  repoPath: string,
  origin: GitHubRepositoryIdentity | null,
  options: HostedReviewExecutionOptions & { executionHostId: ExecutionHostId }
): Promise<HostedReviewCreationEligibility['fork']> {
  if (!origin) {
    return { origin: '', parent: null }
  }
  let parent = knownParents.get(githubRepoIdentityKey(origin))
  if (parent === undefined) {
    const { ghOptions } = await resolveGitHubRepoExecution(
      repoPath,
      origin,
      hostedReviewSshConnectionId(options.executionHostId),
      getHostedReviewLocalGitOptions(options)
    )
    parent = await queryParent(origin, ghOptions)
  }
  return parent === null
    ? undefined
    : { origin: slug(origin), parent: parent ? slug(parent) : null }
}

/** Where to create: `shown` must match what GitHub says now, else null and nothing is created. */
export async function resolvePullRequestTarget(
  origin: GitHubRepositoryIdentity,
  shown: string | undefined,
  ghOptions: GitHubRepoExecOptions
): Promise<GitHubRepositoryIdentity | null> {
  if (shown === undefined || shown === slug(origin)) {
    return origin
  }
  const parent = await queryParent(origin, ghOptions)
  // An empty target was shown as unconfirmed; only a confirmed non-fork makes origin the sole choice.
  if (!shown) {
    return parent === null ? origin : null
  }
  return parent && slug(parent) === shown ? parent : null
}
