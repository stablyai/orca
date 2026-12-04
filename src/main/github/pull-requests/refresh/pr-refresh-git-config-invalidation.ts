import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { getPRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { invalidateRemoteNameListingForRepo } from '../../../git/remotes/remote-name-listing'
import {
  bumpScopeGeneration,
  hostedReviewRepoScope
} from '../../../source-control/hosted-review-scope-generations'
import { invalidateOriginGitHubApiRepositoryForRepo } from '../../repositories/github-api-repository-remote-probe'
import { invalidateOwnerRepoCacheForRepo } from '../../repositories/github-repository-identity'
import { readLocalGitConfigSignature } from '../../repositories/local-git-config-signature'
import { refreshKey, validateCandidate } from './pr-refresh-candidate-policy'
import type { PRRefreshQueue } from './pr-refresh-queue'
import type { PRRefreshRetryState } from './pr-refresh-retry-state'
import type { PRRefreshVisibility } from './pr-refresh-visibility'

const CONFIG_SIGNATURE_CACHE_MAX_ENTRIES = 512
const lastInvalidatedConfigSignature = new Map<string, string>()

/** @internal - exposed for tests only */
export function _resetGitConfigInvalidationSignatures(): void {
  lastInvalidatedConfigSignature.clear()
}

function recordConfigSignature(normalizedPath: string, signature: string): void {
  lastInvalidatedConfigSignature.delete(normalizedPath)
  lastInvalidatedConfigSignature.set(normalizedPath, signature)
  while (lastInvalidatedConfigSignature.size > CONFIG_SIGNATURE_CACHE_MAX_ENTRIES) {
    const oldest = lastInvalidatedConfigSignature.keys().next().value
    if (oldest === undefined) {
      break
    }
    lastInvalidatedConfigSignature.delete(oldest)
  }
}

/** Local `.git/config` writes (e.g. adding or changing a remote) invalidate cached remote-absence
 *  decisions once per distinct config revision and re-queue visible local rows as `'visible'` work
 *  so they retire immediately on visibility loss and respect auto-refresh cadence. */
export function invalidateAndRequeueVisiblePRCandidatesForGitConfigChange(
  repoPaths: Iterable<string>,
  owners: {
    queue: PRRefreshQueue
    retry: PRRefreshRetryState
    visibility: PRRefreshVisibility
    schedule: () => void
  }
): Promise<void> {
  const uniquePaths = new Map<string, string>()
  for (const repoPath of repoPaths) {
    if (!repoPath) {
      continue
    }
    const normalized = normalizeRuntimePathForComparison(repoPath)
    if (!uniquePaths.has(normalized)) {
      uniquePaths.set(normalized, repoPath)
    }
  }
  if (uniquePaths.size === 0) {
    return Promise.resolve()
  }

  return (async () => {
    const changedNormalizedPaths = new Set<string>()
    for (const [normalized, repoPath] of uniquePaths) {
      const signature = await readLocalGitConfigSignature({ repoPath, connectionId: null })
      if (signature !== undefined && lastInvalidatedConfigSignature.get(normalized) === signature) {
        continue
      }
      if (signature !== undefined) {
        recordConfigSignature(normalized, signature)
      }
      invalidateRemoteNameListingForRepo(repoPath)
      invalidateOriginGitHubApiRepositoryForRepo(repoPath)
      invalidateOwnerRepoCacheForRepo(repoPath)
      bumpScopeGeneration(hostedReviewRepoScope(repoPath, LOCAL_EXECUTION_HOST_ID))
      changedNormalizedPaths.add(normalized)
    }
    if (changedNormalizedPaths.size === 0 || getPRAutoRefreshCadence() === 'off') {
      return
    }

    const grouped = new Map<string, { windowId: number; candidate: GitHubPRRefreshCandidate }[]>()
    for (const [windowId, reported] of owners.visibility.reported()) {
      if (reported.connectionId) {
        continue
      }
      if (!changedNormalizedPaths.has(normalizeRuntimePathForComparison(reported.repoPath))) {
        continue
      }
      if (validateCandidate(reported)) {
        continue
      }
      const key = refreshKey(reported)
      const list = grouped.get(key) ?? []
      list.push({ windowId, candidate: reported })
      grouped.set(key, list)
    }

    let enqueuedAny = false
    for (const [key, items] of grouped) {
      const existing = owners.queue.get(key)
      if (existing && (existing.reason !== 'visible' || existing.hosted || existing.watch)) {
        // Preserve higher-priority or non-visible entries (manual, active, post-push, hosted, watch).
        for (const { windowId, candidate } of items) {
          owners.queue.enqueue(candidate, 'visible', 40, windowId, true)
        }
        continue
      }
      owners.retry.releaseFailure(key)
      for (const { windowId, candidate } of items) {
        const current = owners.visibility.candidate(key, candidate)
        owners.queue.enqueue(
          { ...current, cachedFetchedAt: undefined, cachedHasPR: undefined },
          'visible',
          40,
          windowId,
          true
        )
      }
      enqueuedAny = true
    }
    if (enqueuedAny) {
      owners.schedule()
    }
  })()
}
