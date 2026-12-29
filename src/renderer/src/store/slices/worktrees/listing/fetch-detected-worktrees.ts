import { selectDetectedWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import type { WorktreeSlice } from '../worktree-slice-contract'
import {
  appliedWorktreeCatalogVersionPatch,
  isStaleWorktreeCatalogPublication
} from './worktree-catalog-version-state'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { findRepoForHost } from '../../../repos/repo-host-identity'
import { getRepoKind } from '#shared/repository/repo-kind'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import { listDetectedWorktreesForRepoCoalesced } from './detected-worktree-refresh'
import { worktreeListingRefusal } from './detected-worktree-refresh-admission'
import { mergeDetectedWorktreesForHost } from './detected-worktree-host-merge'
import { areDetectedWorktreeResultsEqual } from './worktree-catalog-visibility'
import {
  getProjectHostSetupForRepoHost,
  repoHostId,
  worktreeHostMatchOptions
} from './worktree-host-ownership'
import { getKnownWorktreeIdsForPurge } from './worktree-purge-ids'
import { fetchKnownSshWorktreesForRepo } from './known-ssh-worktree-fetch'
import { notifyRuntimeScopeForbiddenIfNeeded } from './runtime-scope-forbidden-toast'
import {
  captureOrphanRemovalListingToken,
  isCurrentOrphanRemovalListing
} from './orphan-project-removal-fence'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createFetchDetectedWorktrees(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['fetchDetectedWorktrees'] {
  return async (repoId) => {
    try {
      const ownerState = get()
      const requestStartedDetectedWorktrees =
        selectDetectedWorktreesByRepo(ownerState)[repoId]?.worktrees
      const hostId = repoHostId(ownerState, repoId)
      const orphanRemovalToken = captureOrphanRemovalListingToken(repoId, hostId)
      const ownerWasMissingAtStart = !ownerState.repos.some((repo) => repo.id === repoId)
      const setup = getProjectHostSetupForRepoHost(ownerState, repoId, hostId)
      const repoOwner = findRepoForHost(ownerState.repos, repoId, {
        hostId,
        settings: ownerState.settings
      })
      const parsedHost = parseExecutionHostId(hostId)
      const directSshAuthority =
        parsedHost?.kind === 'ssh'
          ? (getCurrentDirectSshAuthority(ownerState, hostId) ?? undefined)
          : undefined
      if (parsedHost?.kind === 'ssh' && !directSshAuthority) {
        // Fallback hydrates store only; detected-only callers retain the existing null return contract.
        await fetchKnownSshWorktreesForRepo(set, repoId, parsedHost.id)
        return null
      }
      const repoKind = repoOwner ? getRepoKind(repoOwner) : undefined
      const refresh = await listDetectedWorktreesForRepoCoalesced(repoId, {
        executionHostId: hostId,
        repoKind,
        directSshAuthority,
        connectionId: repoOwner?.connectionId,
        knownWorktreeIds: getKnownWorktreeIdsForPurge(ownerState, repoId, hostId),
        isStaleCatalogPublication: (result) =>
          !isCurrentOrphanRemovalListing(orphanRemovalToken) ||
          isStaleWorktreeCatalogPublication(
            get(),
            repoId,
            hostId,
            result.catalogVersion,
            result.repoKind ?? repoKind,
            ownerWasMissingAtStart
          )
      })
      if (refresh.status !== 'admitted') {
        return null
      }
      if (!isCurrentOrphanRemovalListing(orphanRemovalToken)) {
        return null
      }
      let admitted = false
      set((s) => {
        if (
          worktreeListingRefusal(
            s,
            refresh,
            repoId,
            hostId,
            ownerWasMissingAtStart && !refresh.directSshAuthority
          )
        ) {
          return s
        }
        admitted = true
        // Why: detected-only refreshes can overlap host-scoped visible refreshes; merge detected state so SSH/runtime rows aren't clobbered.
        const mergedDetected = mergeDetectedWorktreesForHost(
          s.detectedWorktreesByRepo[repoId],
          refresh.result,
          hostId,
          { setup, requestStartedDetectedWorktrees },
          worktreeHostMatchOptions(s, repoId, hostId)
        )
        const versionPatch = appliedWorktreeCatalogVersionPatch(
          s,
          repoId,
          hostId,
          refresh.result.catalogVersion
        )
        return areDetectedWorktreeResultsEqual(s.detectedWorktreesByRepo[repoId], mergedDetected)
          ? Object.keys(versionPatch).length === 0
            ? s
            : versionPatch
          : {
              ...versionPatch,
              detectedWorktreesByRepo: {
                ...s.detectedWorktreesByRepo,
                [repoId]: mergedDetected
              }
            }
      })
      return admitted ? refresh.result : null
    } catch (err) {
      if (notifyRuntimeScopeForbiddenIfNeeded(err)) {
        return null
      }
      console.error(`Failed to fetch detected worktrees for repo ${repoId}:`, err)
      return null
    }
  }
}
