import type { GitHubRepositoryIdentity } from '#shared/github/repositories/repository-identity'
import {
  githubRepoIdentityKey,
  isDefaultGitHubHost
} from '#shared/github/repositories/repository-identity-key'
import type { HostedReviewCreationEligibility } from '#shared/source-control/hosted-review/hosted-review-contracts'
import {
  resolveGitHubRepoExecution,
  type GitHubRepoExecOptions
} from '../../repositories/github-api-repository'
import {
  getGitHubApiRepositoryForRemote,
  getOriginGitHubApiRepository
} from '../../repositories/github-api-repository-remote-probe'
import { resolveOriginWithStandIn } from '../../../git/remotes/origin-stand-in-remote'
import { queryGitHubForkParent } from '../fetch/repo-slug-upstream'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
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
  const connectionId = hostedReviewSshConnectionId(options.executionHostId)
  const gitOptions = getHostedReviewLocalGitOptions(options)
  // Pushes need the remote's name: the fork can be another remote when `origin` is a local path.
  const remote = await resolveOriginWithStandIn(repoPath, connectionId, gitOptions, async (name) =>
    (await getGitHubApiRepositoryForRemote(repoPath, name, connectionId, gitOptions)) ? name : null
  ).catch(() => null)
  if (!origin || !remote) {
    return { origin: '', remote: '', parent: null }
  }
  let parent = knownParents.get(githubRepoIdentityKey(origin))
  if (parent === undefined) {
    const { ghOptions } = await resolveGitHubRepoExecution(
      repoPath,
      origin,
      connectionId,
      gitOptions
    )
    parent = await queryParent(origin, ghOptions)
  }
  return parent === null
    ? undefined
    : { origin: slug(origin), remote, parent: parent ? slug(parent) : null }
}

/** GitHub's part of the creation eligibility: the fork, or that a stack can be created. */
export async function getGitHubCreationTarget(
  args: HostedReviewExecutionOptions & { repoPath: string; executionHostId: ExecutionHostId },
  hasReview: boolean
): Promise<Pick<HostedReviewCreationEligibility, 'fork' | 'stackedCreationSupported'>> {
  const connectionId = hostedReviewSshConnectionId(args.executionHostId)
  const origin = await getOriginGitHubApiRepository(
    args.repoPath,
    connectionId,
    getHostedReviewLocalGitOptions(args)
  ).catch(() => null)
  const fork = hasReview ? undefined : await getPullRequestFork(args.repoPath, origin, args)
  if (fork) {
    return { fork }
  }
  return origin && isDefaultGitHubHost(origin.host) ? { stackedCreationSupported: true } : {}
}

/** Where to create, or null for nothing: an empty or outdated `shown` never authorizes a target. */
export async function resolvePullRequestTarget(
  origin: GitHubRepositoryIdentity,
  shown: string | undefined,
  ghOptions: GitHubRepoExecOptions
): Promise<GitHubRepositoryIdentity | null> {
  if (shown === undefined || shown === slug(origin)) {
    return origin
  }
  const parent = await queryParent(origin, ghOptions)
  return parent && slug(parent) === shown ? parent : null
}
