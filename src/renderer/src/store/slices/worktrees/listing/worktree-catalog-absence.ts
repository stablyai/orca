import type { AppState } from '../../../types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  repoCatalogCoversWorktree,
  splitWorktreeId,
  worktreeIdentityKey
} from '../../../../../../shared/worktree/id'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import type { DetectedWorktreeListResult, Worktree } from '../../../../../../shared/worktree/types'
import { structuralValuesEqualIgnoringUndefined } from '../../../../../../shared/collections/structural-value-equality'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import { isCurrentDetectedWorktreeRefresh } from './detected-worktree-refresh-admission'
import { worktreeCatalogVersionKey } from './worktree-catalog-version-state'
import {
  repoHasExactlyOneExecutionHostOwner,
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from './worktree-host-ownership'
import type {
  AdmittedDetectedWorktreeRefresh,
  WorktreeCatalogAuthority
} from './worktree-slice-types'

type CatalogAuthorityState = Pick<
  AppState,
  'runtimeEnvironments' | 'worktreeCatalogAuthorityByRepoHost'
>

export function usesCachedWorktreeIdentity(
  result: DetectedWorktreeListResult,
  hostId: ExecutionHostId
): boolean {
  return (
    !result.authoritative &&
    (!!result.wslDistroStopped ||
      ((hostId === LOCAL_EXECUTION_HOST_ID || hostId.startsWith('runtime:')) &&
        result.source === 'metadata-fallback'))
  )
}

function runtimePairingRevision(state: CatalogAuthorityState, environmentId?: string) {
  const runtime = state.runtimeEnvironments.find((environment) => environment.id === environmentId)
  return runtime?.pairingRevision ?? runtime?.createdAt
}

export function appliedWorktreeCatalogAuthorityPatch(
  state: CatalogAuthorityState,
  repoId: string,
  refresh: AdmittedDetectedWorktreeRefresh
): Pick<AppState, 'worktreeCatalogAuthorityByRepoHost'> | null {
  const { executionHostId, runtimeAuthority, directSshAuthority, result } = refresh
  const catalogs = state.worktreeCatalogAuthorityByRepoHost
  const key = worktreeCatalogVersionKey(repoId, executionHostId)
  const authority: WorktreeCatalogAuthority | undefined =
    result.authoritative && result.source === 'git'
      ? {
          executionHostId,
          runtimeAuthority,
          directSshAuthority,
          pairingRevision:
            runtimeAuthority && runtimePairingRevision(state, runtimeAuthority.environmentId)
        }
      : undefined
  return structuralValuesEqualIgnoringUndefined(catalogs[key], authority)
    ? null
    : { worktreeCatalogAuthorityByRepoHost: { ...catalogs, [key]: authority } }
}

type CatalogEntry = Pick<Worktree, 'id' | 'hostId' | 'runtimeOwnerEnvironmentId' | 'removalError'>
const byIdentity = new WeakMap<readonly CatalogEntry[], Map<string, CatalogEntry[]>>()

// Activity can check many missing sessions against one immutable catalog.
function catalogEntries(
  rows: readonly CatalogEntry[],
  identity: string
): CatalogEntry[] | undefined {
  let index = byIdentity.get(rows)
  if (!index) {
    index = Map.groupBy(rows, (row) => worktreeIdentityKey(row.id))
    byIdentity.set(rows, index)
  }
  return index.get(identity)
}

export function catalogHasFailedRemoval(
  state: Pick<AppState, 'repos' | 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  worktreeId: string,
  hostId: ExecutionHostId,
  matchesCheckout: (id: string) => boolean
): boolean {
  const repoId = splitWorktreeId(worktreeId)?.repoId
  if (!repoId) {
    return false
  }
  const identity = worktreeIdentityKey(worktreeId)
  const options = worktreeHostMatchOptions(state, repoId, hostId)
  const visible = selectWorktreesByRepo(state)[repoId]
  const detected = selectDetectedWorktreesByRepo(state)[repoId]?.worktrees
  return [visible, detected].some(
    (rows) =>
      rows &&
      catalogEntries(rows, identity)?.some(
        (row) =>
          row.removalError && worktreeMatchesHost(row, hostId, options) && matchesCheckout(row.id)
      )
  )
}

/** Whether the host's own listing of the repo is in, from the connection and pairing it has now. */
export function hasCurrentWorktreeCatalog(
  state: CatalogAuthorityState & Pick<AppState, 'sshConnectionStates'>,
  repoId: string,
  hostId: ExecutionHostId
): boolean {
  const authority =
    state.worktreeCatalogAuthorityByRepoHost[worktreeCatalogVersionKey(repoId, hostId)]
  return (
    authority !== undefined &&
    isCurrentDetectedWorktreeRefresh(state, authority) &&
    (!authority.runtimeAuthority ||
      authority.pairingRevision ===
        runtimePairingRevision(state, authority.runtimeAuthority.environmentId))
  )
}

export function worktreeCatalogConfirmsAbsence(
  state: CatalogAuthorityState &
    Pick<AppState, 'repos' | 'sshConnectionStates' | 'worktreesByRepo' | 'detectedWorktreesByRepo'>,
  worktreeId: string,
  hostId: ExecutionHostId
): boolean {
  const parsed = splitWorktreeId(worktreeId)
  if (!parsed) {
    return false
  }
  const { repoId } = parsed
  const detected = selectDetectedWorktreesByRepo(state)[repoId]
  if (
    !detected ||
    !hasCurrentWorktreeCatalog(state, repoId, hostId) ||
    !repoHasExactlyOneExecutionHostOwner(state, repoId, hostId, false)
  ) {
    return false
  }
  const repo = findIndexedRepoOwnerForHost(state.repos, repoId, hostId)
  if (!repo || !repoCatalogCoversWorktree(repo, worktreeId)) {
    return false
  }
  const options = worktreeHostMatchOptions(state, repoId, hostId)
  const identity = worktreeIdentityKey(worktreeId)
  return ![detected.worktrees, selectWorktreesByRepo(state)[repoId]].some(
    (rows) =>
      rows &&
      catalogEntries(rows, identity)?.some((row) => worktreeMatchesHost(row, hostId, options))
  )
}
