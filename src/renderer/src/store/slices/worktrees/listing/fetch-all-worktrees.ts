import { resolveQualifiedIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { getWorktreeRemovalAmbiguousError } from './worktree-slice-constants'
import { translate } from '@/i18n/i18n'
import type { WorktreeSlice } from '../worktree-slice-contract'
import { isStaleWorktreeCatalogPublication } from './worktree-catalog-version-state'
import type { WorktreeCatalogAuthority } from './worktree-slice-types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { currentDetectedWorktreeProviderSequence } from './detected-worktree-refresh-leases'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { SshExecutionHostId } from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import {
  currentRuntimeWorktreeProviderSequence,
  isStaleRuntimeGenerationError,
  listDetectedWorktreesForRepoCoalesced
} from './detected-worktree-refresh'
import { getProjectHostSetupForRepoHost } from './worktree-host-ownership'
import { getKnownWorktreeIdsForPurge } from './worktree-purge-ids'
import {
  fetchKnownSshWorktreesForRepo,
  prefetchKnownSshWorktreesForRepos
} from './known-ssh-worktree-fetch'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { listingMetadataCoverage } from './workspace-metadata-coverage'
import { notifyRuntimeScopeForbiddenIfNeeded } from './runtime-scope-forbidden-toast'
import { createStartupWorktreeBatch, mapReposForWorktreeRefresh } from './worktree-refresh-pool'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import { purgeHydratedWorktrees } from './hydrated-worktree-purge'
import { isCurrentRefreshFailure, type WorktreeRefreshResult } from './worktree-refresh-result'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createFetchAllWorktrees(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['fetchAllWorktrees'] {
  return async (options) => {
    const repos = options?.visibilityOwnerHostId
      ? get().repos.filter((repo) => {
          const repoHost = parseExecutionHostId(getRepoExecutionHostId(repo))
          const ownerHost = parseExecutionHostId(options.visibilityOwnerHostId)
          return ownerHost?.kind === 'runtime'
            ? repoHost?.kind === 'runtime' && repoHost.environmentId === ownerHost.environmentId
            : repoHost?.kind !== 'runtime'
        })
      : get().repos
    const purgeRemovedWorktrees = get().hasHydratedWorktreePurge || !!options?.visibilityOwnerHostId
    const waitForStartupBatch =
      options?.hydrationPurge === 'defer' ? createStartupWorktreeBatch(repos.length) : undefined
    const connectingSshRequests: { repoId: string; executionHostId: SshExecutionHostId }[] = []
    for (const repo of repos) {
      const parsedHost = parseExecutionHostId(getRepoExecutionHostId(repo))
      if (parsedHost?.kind === 'ssh' && !getCurrentDirectSshAuthority(get(), parsedHost.id)) {
        connectingSshRequests.push({ repoId: repo.id, executionHostId: parsedHost.id })
      }
    }
    // Let local and connected-host scans start while disconnected SSH metadata is loading.
    const prefetchedKeysPromise = prefetchKnownSshWorktreesForRepos(
      set,
      connectingSshRequests
    ).catch((err) => {
      console.error('Failed to fetch persisted SSH worktrees:', err)
      return new Set<string>()
    })
    const results = await mapReposForWorktreeRefresh(
      repos,
      async (repo): Promise<WorktreeRefreshResult> => {
        const hostId = getRepoExecutionHostId(repo)
        const parsedHost = parseExecutionHostId(hostId)
        // A new waiter can join an older request. Only scans started after this refresh supersede it.
        let requestedAfter =
          parsedHost?.kind === 'runtime'
            ? currentRuntimeWorktreeProviderSequence()
            : currentDetectedWorktreeProviderSequence()
        const failed = { repoId: repo.id, hostId, refresh: null }
        const authority: WorktreeCatalogAuthority = { executionHostId: hostId }
        const rejected = (error: unknown, refresh: WorktreeRefreshResult['refresh'] = null) => {
          const failure = {
            ...authority,
            repoId: repo.id,
            path: repo.path,
            requestedAfter,
            error:
              error instanceof RuntimeRpcCallError && error.code === 'selector_ambiguous'
                ? getWorktreeRemovalAmbiguousError()
                : error,
            connectionId: getRepoSshConnectionId(repo)
          }
          return isCurrentRefreshFailure(get(), failure) ? { ...failed, refresh, failure } : failed
        }
        try {
          const requestStartedState = get()
          const requestStartedWorktrees = selectWorktreesByRepo(requestStartedState)[repo.id]
          const requestStartedDetectedWorktrees =
            selectDetectedWorktreesByRepo(requestStartedState)[repo.id]?.worktrees
          const setup = getProjectHostSetupForRepoHost(requestStartedState, repo.id, hostId)
          const directSshAuthority =
            parsedHost?.kind === 'ssh'
              ? (getCurrentDirectSshAuthority(requestStartedState, hostId) ?? undefined)
              : undefined
          authority.directSshAuthority = directSshAuthority
          if (parsedHost?.kind === 'ssh' && !directSshAuthority) {
            const prefetchedKeys = await prefetchedKeysPromise
            // Why: a repo that lost authority after the prefetch snapshot was never covered, so read its metadata individually.
            if (!prefetchedKeys.has(`${repo.id}\0${parsedHost.id}`)) {
              await fetchKnownSshWorktreesForRepo(set, repo.id, parsedHost.id)
            }
            return failed
          }
          const repoKind = getRepoKind(repo)
          const refresh = await listDetectedWorktreesForRepoCoalesced(repo.id, {
            executionHostId: hostId,
            repoKind,
            waitForStartupBatch:
              requestStartedDetectedWorktrees === undefined ? waitForStartupBatch : undefined,
            reuseRecentCompatibilityFailure: true,
            directSshAuthority,
            connectionId: repo.connectionId,
            onRuntimeAttempt: (runtime) => {
              requestedAfter = currentRuntimeWorktreeProviderSequence()
              authority.runtimeAuthority = runtime
            },
            knownWorktreeIds: getKnownWorktreeIdsForPurge(requestStartedState, repo.id, hostId),
            isStaleCatalogPublication: (result) =>
              isStaleWorktreeCatalogPublication(
                get(),
                repo.id,
                hostId,
                result.catalogVersion,
                result.repoKind ?? repoKind
              )
          })
          if (refresh.status !== 'admitted') {
            if (directSshAuthority && refresh.providerResult.status === 'timed-out') {
              return rejected(
                translate(
                  'worktree.nestedRemoval.scanTimedOut',
                  'The SSH workspace scan timed out.'
                )
              )
            }
            return refresh.error === undefined ? failed : rejected(refresh.error)
          }
          const metadata = listingMetadataCoverage(get(), repo.id, hostId, refresh)
          const outcome = mergeFetchedWorktrees(set, get, {
            repoId: repo.id,
            hostId,
            ownerWasMissingAtStart: false,
            requestStartedWorktrees,
            requestStartedDetectedWorktrees,
            setup,
            refresh: metadata.refresh,
            purgeRemovedWorktrees
          })
          const reason = !refresh.result.authoritative && refresh.result.unavailableReason
          if (outcome !== 'applied') {
            if (
              !reason ||
              outcome !== 'not-current' ||
              !authority.runtimeAuthority ||
              isStaleWorktreeCatalogPublication(
                get(),
                repo.id,
                hostId,
                refresh.result.catalogVersion
              )
            ) {
              return failed
            }
            const owner = resolveQualifiedIndexedRepoOwnerForHost(get().repos, repo.id, hostId)
            return owner.kind === 'ambiguous'
              ? rejected(getWorktreeRemovalAmbiguousError())
              : rejected(reason)
          }
          metadata.settle((id, fetchOptions) => get().fetchWorktrees(id, fetchOptions))
          return reason ? rejected(reason, refresh) : { repoId: repo.id, hostId, refresh }
        } catch (err) {
          if (!notifyRuntimeScopeForbiddenIfNeeded(err)) {
            console.error(`Failed to fetch worktrees for repo ${repo.id}:`, err)
            return isStaleRuntimeGenerationError(err) ? failed : rejected(err)
          }
          return failed
        }
      }
    )
    if (!options?.visibilityOwnerHostId && options?.hydrationPurge !== 'defer') {
      purgeHydratedWorktrees(set, get, results)
    }
    return results
  }
}
