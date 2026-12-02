import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { DirectSshWorktreeFetchOptions, WorktreeFetchOptions } from './worktree-fetch-options'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { HostQualifiedDetectedWorktreeResult } from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { isStaleWorktreeCatalogPublication } from './worktree-catalog-version-state'
import type { WorktreeSliceGet, WorktreeSliceSet } from './worktree-slice-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { findRepoForHost } from '../../../repos/repo-host-identity'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import { listDetectedWorktreesForRepoCoalesced } from './detected-worktree-refresh'
import { staleDetectedWorktreeProviderResult } from './detected-worktree-refresh-admission'
import {
  getKnownWorktreeIdsForPurge,
  getProjectHostSetupForRepoHost,
  repoHostId
} from './worktree-host-ownership'
import { fetchKnownSshWorktreesForRepo } from './known-ssh-worktree-fetch'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { listingMetadataCoverage } from './workspace-metadata-coverage'
import { notifyRuntimeScopeForbiddenIfNeeded } from './runtime-scope-forbidden-toast'
import { refreshRemoteWorktreeLineageBestEffort } from '../metadata/worktree-lineage-refresh'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'

export function createFetchWorktrees(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['fetchWorktrees'] {
  // Why declared overloads: the slice type is an overload pair, and a declaration carries it
  // without asserting the implementation into shape.
  function fetchWorktrees(
    repoId: string,
    options: DirectSshWorktreeFetchOptions
  ): Promise<HostQualifiedDetectedWorktreeResult>
  function fetchWorktrees(repoId: string, options?: WorktreeFetchOptions): Promise<boolean>
  async function fetchWorktrees(
    repoId: string,
    options?: WorktreeFetchOptions | DirectSshWorktreeFetchOptions
  ): Promise<boolean | HostQualifiedDetectedWorktreeResult> {
    return fetchWorktreesAttempt(repoId, options, true)
  }
  async function fetchWorktreesAttempt(
    repoId: string,
    options: WorktreeFetchOptions | DirectSshWorktreeFetchOptions | undefined,
    relistIfStale: boolean
  ): Promise<boolean | HostQualifiedDetectedWorktreeResult> {
    const directCallerAuthority =
      options && 'directSshAuthority' in options ? options.directSshAuthority : undefined
    try {
      const ownerState = get()
      const requestStartedWorktrees = selectWorktreesByRepo(ownerState)[repoId]
      const requestStartedDetectedWorktrees =
        selectDetectedWorktreesByRepo(ownerState)[repoId]?.worktrees
      const repoOwners = ownerState.repos.filter((repo) => repo.id === repoId)
      const ownerWasMissingAtStart = repoOwners.length === 0
      const hasLocalOwner = repoOwners.some(
        (repo) => getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
      )
      // Why: a local event may share its repo id with the focused runtime; prefer
      // the local owner without redirecting runtime/SSH-only repos.
      const useLocalOwner =
        options?.forceLocalOwner === true && (hasLocalOwner || repoOwners.length === 0)
      const hostId = useLocalOwner
        ? LOCAL_EXECUTION_HOST_ID
        : repoHostId(ownerState, repoId, options?.executionHostId)
      const setup = getProjectHostSetupForRepoHost(ownerState, repoId, hostId)
      const repoOwner = findRepoForHost(ownerState.repos, repoId, {
        hostId,
        settings: ownerState.settings
      })
      const parsedHost = parseExecutionHostId(hostId)
      const directSshAuthority =
        parsedHost?.kind === 'ssh'
          ? (directCallerAuthority ?? getCurrentDirectSshAuthority(ownerState, hostId) ?? undefined)
          : undefined
      if (parsedHost?.kind === 'ssh' && !directSshAuthority) {
        // Authoritative-only callers must not receive non-authoritative store side effects before false returns.
        if (!options?.requireAuthoritative) {
          await fetchKnownSshWorktreesForRepo(set, repoId, parsedHost.id)
        }
        return false
      }
      const repoKind = repoOwner ? getRepoKind(repoOwner) : undefined
      const refresh = await listDetectedWorktreesForRepoCoalesced(repoId, {
        executionHostId: hostId,
        repoKind,
        requireAuthoritative: options?.requireAuthoritative,
        directSshAuthority,
        connectionId: repoOwner?.connectionId,
        knownWorktreeIds: getKnownWorktreeIdsForPurge(ownerState, repoId, hostId),
        isStaleCatalogPublication: (result) =>
          isStaleWorktreeCatalogPublication(
            get(),
            repoId,
            hostId,
            result.catalogVersion,
            result.repoKind ?? repoKind,
            ownerWasMissingAtStart
          ),
        ...(options?.forceFresh ? { forceFresh: true } : {})
      })
      if (refresh.status !== 'admitted') {
        return directCallerAuthority ? refresh.providerResult : false
      }
      if (options?.requireAuthoritative && !refresh.result.authoritative) {
        return directCallerAuthority ? (refresh.providerResult ?? false) : false
      }
      const metadata = listingMetadataCoverage(get(), repoId, hostId, refresh)
      const outcome = mergeFetchedWorktrees(set, get, {
        repoId,
        hostId,
        ownerWasMissingAtStart,
        missingDirectSshOwnerReposSnapshot:
          ownerWasMissingAtStart && options?.executionHostId === hostId
            ? ownerState.repos
            : undefined,
        requestStartedWorktrees,
        requestStartedDetectedWorktrees,
        setup,
        refresh: metadata.refresh
      })
      if (outcome === 'applied') {
        metadata.settle((id, fetchOptions) => get().fetchWorktrees(id, fetchOptions))
      }
      switch (outcome) {
        case 'applied':
          break
        case 'superseded':
          // Direct callers retain current-catalog result; joined refreshes relist once after supersession or their only older answer leaves no follow-up.
          if (directCallerAuthority) {
            return refresh.providerResult ?? false
          }
          return relistIfStale ? await fetchWorktreesAttempt(repoId, options, false) : false
        case 'not-current':
          return directCallerAuthority
            ? (staleDetectedWorktreeProviderResult(refresh) ?? false)
            : false
      }
      // Direct SSH lineage requires its own qualified authority result.
      // Bulk runtime callers apply one final host-wide snapshot after all repo merges.
      if (!directSshAuthority && !options?.suppressRemoteLineageRefresh) {
        await refreshRemoteWorktreeLineageBestEffort(ipcOrRuntimeTargetForHostId(hostId), set, get)
      }
      return directCallerAuthority ? refresh.providerResult! : refresh.result.authoritative
    } catch (err) {
      if (notifyRuntimeScopeForbiddenIfNeeded(err)) {
        return false
      }
      console.error(`Failed to fetch worktrees for repo ${repoId}:`, err)
      return false
    }
  }
  return fetchWorktrees
}
