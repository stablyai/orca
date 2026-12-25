import type { WorktreeSlice } from '../worktree-slice-contract'
import { isStaleWorktreeCatalogPublication } from './worktree-catalog-version-state'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import { listDetectedWorktreesForRepoCoalesced } from './detected-worktree-refresh'
import type { SshExecutionHostId } from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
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
import type { WorktreeRefreshResult } from './worktree-refresh-result'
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
        const failed = { repoId: repo.id, hostId, refresh: null }
        try {
          const requestStartedState = get()
          const requestStartedWorktrees = selectWorktreesByRepo(requestStartedState)[repo.id]
          const requestStartedDetectedWorktrees =
            selectDetectedWorktreesByRepo(requestStartedState)[repo.id]?.worktrees
          const setup = getProjectHostSetupForRepoHost(requestStartedState, repo.id, hostId)
          const parsedHost = parseExecutionHostId(hostId)
          const directSshAuthority =
            parsedHost?.kind === 'ssh'
              ? (getCurrentDirectSshAuthority(requestStartedState, hostId) ?? undefined)
              : undefined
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
            return failed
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
          if (outcome === 'applied') {
            metadata.settle((id, fetchOptions) => get().fetchWorktrees(id, fetchOptions))
          }
          return outcome === 'applied' ? { repoId: repo.id, hostId, refresh } : failed
        } catch (err) {
          if (!notifyRuntimeScopeForbiddenIfNeeded(err)) {
            console.error(`Failed to fetch worktrees for repo ${repo.id}:`, err)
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
