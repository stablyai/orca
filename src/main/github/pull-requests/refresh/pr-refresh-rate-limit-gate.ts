import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { getOriginGitHubApiRepository } from '../../repositories/github-api-repository-remote-probe'
import { ghRepoExecOptions, githubRepoContext } from '../../repositories/github-repository-identity'
import { hasNoResolvableLocalGitRemotes } from '../../repositories/local-git-remote-availability'
import { ensureRateLimitReading } from '../../api/rate-limit-reading'
import { repositoryRateLimitGuard, spendsSharedGitHubComQuota } from '../../api/rate-limit'

const BUCKETS = ['core', 'graphql'] as const

export async function prRefreshRateLimitPausedUntil(
  candidate: GitHubPRRefreshCandidate,
  warmSharedSnapshot: boolean
): Promise<number | null> {
  const executionOptions = ghRepoExecOptions(
    githubRepoContext(candidate.repoPath, candidate.connectionId, candidate.localGitOptions)
  )
  const repository = await getOriginGitHubApiRepository(
    candidate.repoPath,
    candidate.connectionId,
    executionOptions
  )
  if (
    repository === null &&
    !candidate.connectionId &&
    !candidate.linkedPRUrl &&
    (await hasNoResolvableLocalGitRemotes(
      candidate.repoPath,
      candidate.connectionId,
      candidate.localGitOptions
    ))
  ) {
    return null
  }
  if (warmSharedSnapshot && spendsSharedGitHubComQuota(repository, executionOptions)) {
    await ensureRateLimitReading(BUCKETS)
  }
  const blockedGuard = BUCKETS.map((bucket) =>
    repositoryRateLimitGuard(repository, bucket, executionOptions)
  ).find((guard) => guard.blocked)
  return blockedGuard?.blocked ? blockedGuard.resetAt * 1000 : null
}
