import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { DirectSshWorktreeFetchOptions, WorktreeFetchOptions } from './worktree-fetch-options'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../../shared/worktree/types'
import type { HostQualifiedDetectedWorktreeResult } from '../../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { isStaleWorktreeCatalogPublication } from './worktree-catalog-version-state'
import {
  LOCAL_EXECUTION_HOST_ID,
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { findRepoForHost } from '../../../repos/repo-host-identity'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import { getCurrentDirectSshAuthority } from './direct-ssh-authority'
import { listDetectedWorktreesForRepoCoalesced } from './detected-worktree-refresh'
import {
  staleDetectedWorktreeProviderResult,
  worktreeListingRefusal,
  type WorktreeListingMergeOutcome
} from './detected-worktree-refresh-admission'
import { getProjectHostSetupForRepoHost, repoHostId } from './worktree-host-ownership'
import { getKnownWorktreeIdsForPurge } from './worktree-purge-ids'
import { fetchKnownSshWorktreesForRepo } from './known-ssh-worktree-fetch'
import { mergeFetchedWorktrees } from './fetched-worktree-merge'
import { listingMetadataCoverage } from './workspace-metadata-coverage'
import { notifyRuntimeScopeForbiddenIfNeeded } from './runtime-scope-forbidden-toast'
import { refreshRemoteWorktreeLineageBestEffort } from '../metadata/worktree-lineage-refresh'
import { acquireSharedRuntimeWorktreeScan } from './runtime-worktree-scan-record'
import type { AdmittedDetectedWorktreeRefresh } from './worktree-slice-types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import type { AppStoreGet, AppStoreSet } from '../../../types'

type SharedRuntimeScanCheck =
  | { kind: 'done'; result: boolean }
  | { kind: 'retry' }
  | {
      kind: 'scan'
      forceFresh: boolean
      finish: (refresh: AdmittedDetectedWorktreeRefresh | null) => void
    }

const noopFinish = (): void => {}

async function resolveSharedRuntimeScan(
  set: AppStoreSet,
  get: AppStoreGet,
  repoId: string,
  hostId: ExecutionHostId,
  options: WorktreeFetchOptions | DirectSshWorktreeFetchOptions | undefined,
  relistIfStale: boolean,
  ownerWasMissingAtStart: boolean
): Promise<SharedRuntimeScanCheck> {
  const parsedHost = parseExecutionHostId(hostId)
  if (
    !relistIfStale ||
    !options?.shareRuntimeScan ||
    parsedHost?.kind !== 'runtime' ||
    options.forceFresh ||
    'directSshAuthority' in options ||
    ownerWasMissingAtStart
  ) {
    return { kind: 'scan', forceFresh: options?.forceFresh === true, finish: noopFinish }
  }
  const shared = await acquireSharedRuntimeWorktreeScan(
    parsedHost.environmentId,
    repoId,
    (refresh) => worktreeListingRefusal(get(), refresh, repoId, hostId, false)
  )
  if (shared.kind === 'reuse') {
    if (!options.suppressRemoteLineageRefresh) {
      await refreshRemoteWorktreeLineageBestEffort(ipcOrRuntimeTargetForHostId(hostId), set, get)
    }
    return { kind: 'done', result: shared.refresh.result.authoritative }
  }
  if (shared.kind === 'refused') {
    return shared.refusal === 'superseded' ? { kind: 'retry' } : { kind: 'done', result: false }
  }
  return shared
}

export function createFetchWorktrees(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['fetchWorktrees'] {
  // One shared scan result merges once while the repo's slices are still the ones it published.
  const appliedListings = new WeakMap<
    DetectedWorktreeListResult,
    {
      hostId: ExecutionHostId
      setup: ProjectHostSetup | undefined
      worktrees: Worktree[] | undefined
      detectedWorktrees: DetectedWorktreeListResult | undefined
    }
  >()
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
    let finishScan: (refresh: AdmittedDetectedWorktreeRefresh | null) => void = noopFinish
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
      const shared = await resolveSharedRuntimeScan(
        set,
        get,
        repoId,
        hostId,
        options,
        relistIfStale,
        ownerWasMissingAtStart
      )
      if (shared.kind === 'done') {
        return shared.result
      }
      if (shared.kind === 'retry') {
        return await fetchWorktreesAttempt(repoId, options, false)
      }
      finishScan = shared.finish
      const { forceFresh } = shared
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
        waitForStartupBatch:
          requestStartedWorktrees === undefined ? options?.waitForStartupBatch : undefined,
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
        ...(forceFresh ? { forceFresh: true } : {})
      })
      if (refresh.status !== 'admitted') {
        return directCallerAuthority ? refresh.providerResult : false
      }
      if (options?.requireAuthoritative && !refresh.result.authoritative) {
        return directCallerAuthority ? (refresh.providerResult ?? false) : false
      }
      const missingOwnerRepos =
        ownerWasMissingAtStart && options?.executionHostId === hostId ? ownerState.repos : undefined
      const current = get()
      const applied = appliedListings.get(refresh.result)
      let outcome: WorktreeListingMergeOutcome
      if (
        applied?.hostId === hostId &&
        applied.setup === setup &&
        applied.worktrees === selectWorktreesByRepo(current)[repoId] &&
        applied.detectedWorktrees === selectDetectedWorktreesByRepo(current)[repoId]
      ) {
        // The fence still runs: a disconnect or newer catalog between waiters must be honored.
        outcome =
          worktreeListingRefusal(
            current,
            refresh,
            repoId,
            hostId,
            ownerWasMissingAtStart &&
              (!refresh.directSshAuthority || current.repos === missingOwnerRepos)
          ) ?? 'applied'
      } else {
        const metadata = listingMetadataCoverage(current, repoId, hostId, refresh)
        outcome = mergeFetchedWorktrees(set, get, {
          repoId,
          hostId,
          ownerWasMissingAtStart,
          missingDirectSshOwnerReposSnapshot: missingOwnerRepos,
          requestStartedWorktrees,
          requestStartedDetectedWorktrees,
          setup,
          refresh: metadata.refresh
        })
        if (outcome === 'applied') {
          const published = get()
          appliedListings.set(refresh.result, {
            hostId,
            setup,
            worktrees: selectWorktreesByRepo(published)[repoId],
            detectedWorktrees: selectDetectedWorktreesByRepo(published)[repoId]
          })
          metadata.settle((id, fetchOptions) => get().fetchWorktrees(id, fetchOptions))
        }
      }
      finishScan(outcome === 'applied' ? refresh : null)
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
    } finally {
      finishScan(null)
    }
  }
  return fetchWorktrees
}
