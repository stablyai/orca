import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { invalidateRemoteNameListingForRepo } from '../../../git/remotes/remote-name-listing'
import {
  bumpScopeGeneration,
  hostedReviewRepoScope
} from '../../../source-control/hosted-review-scope-generations'
import { invalidateOriginGitHubApiRepositoryForRepo } from '../../repositories/github-api-repository-remote-probe'
import { invalidateOwnerRepoCacheForRepo } from '../../repositories/github-repository-identity'
import { refreshKey, validateCandidate } from './pr-refresh-candidate-policy'
import type { PRRefreshQueue } from './pr-refresh-queue'
import type { PRRefreshRetryState } from './pr-refresh-retry-state'
import type { PRRefreshVisibility } from './pr-refresh-visibility'

/** Local `.git/config` writes (e.g. adding or changing a remote) invalidate cached remote-absence
 *  decisions and re-queue currently visible local rows so they refresh without timer polling. */
export function invalidateAndRequeueVisiblePRCandidatesForGitConfigChange(
  repoPaths: Iterable<string>,
  owners: {
    queue: PRRefreshQueue
    retry: PRRefreshRetryState
    visibility: PRRefreshVisibility
    schedule: () => void
  }
): void {
  const normalizedPaths = new Set<string>()
  for (const repoPath of repoPaths) {
    if (!repoPath) {
      continue
    }
    invalidateRemoteNameListingForRepo(repoPath)
    invalidateOriginGitHubApiRepositoryForRepo(repoPath)
    invalidateOwnerRepoCacheForRepo(repoPath)
    bumpScopeGeneration(hostedReviewRepoScope(repoPath, LOCAL_EXECUTION_HOST_ID))
    normalizedPaths.add(normalizeRuntimePathForComparison(repoPath))
  }
  if (normalizedPaths.size === 0) {
    return
  }
  let enqueuedAny = false
  for (const [windowId, reported] of owners.visibility.reported()) {
    if (reported.connectionId) {
      continue
    }
    if (!normalizedPaths.has(normalizeRuntimePathForComparison(reported.repoPath))) {
      continue
    }
    const key = refreshKey(reported)
    if (validateCandidate(reported)) {
      continue
    }
    owners.queue.delete(key)
    owners.retry.reset(key)
    owners.queue.enqueue(owners.visibility.candidate(key, reported), 'active', 80, windowId)
    enqueuedAny = true
  }
  if (enqueuedAny) {
    owners.schedule()
  }
}
