import type { PairedDeviceIds } from '@/store/slices/runtime-status/paired-device-id-slot'
import { getVisibleWorkspaceHostIdSet } from '@/components/sidebar/worktree-list/listing/visible-worktree-host-scope'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { RelayedWslCopies } from '../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import type { AppState } from '@/store/types'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  countUnreadFolderRows,
  countUnreadParentsKeptByChildren,
  countUnreadWorktreesInBucket,
  NOT_OWNED_ELSEWHERE,
  type BucketUnread
} from './unread-badge-count'
import {
  isLineageMetadataInvalidated,
  sameBucketLineageVisibility,
  sameCreatorProvenance,
  sameOwnedElsewhere
} from './unread-badge-lineage-invalidation'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { sameHiddenExecutionHostIds } from '../../../../shared/execution-host/hidden-remote-hosts'
import { readHiddenExecutionHostIdSet } from '@/runtime/hosts/hidden/read-hidden-remote-hosts'
import { relayedWslHostsSnapshot } from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../shared/remote-runtime/relay/relayed-wsl-host-view'

/** Inputs both counts read: which hosts the sidebar shows. */
function sameHostScope(previous: AppState, next: AppState): boolean {
  const nextHidden = next.settings?.hiddenExecutionHostIds
  return (
    sameHiddenExecutionHostIds(previous.settings?.hiddenExecutionHostIds, nextHidden) &&
    (!(nextHidden && nextHidden.length > 0) ||
      previous.runtimeEnvironments === next.runtimeEnvironments) &&
    previous.workspaceHostScope === next.workspaceHostScope &&
    previous.visibleWorkspaceHostIds === next.visibleWorkspaceHostIds &&
    previous.settings?.activeRuntimeEnvironmentId === next.settings?.activeRuntimeEnvironmentId &&
    previous.hideWorkspacesFromOtherDevices === next.hideWorkspacesFromOtherDevices
  )
}

/** The folder fields the count reads; activity timestamps and names are not among them. */
function sameBadgeFolder(previous: FolderWorkspace, next: FolderWorkspace): boolean {
  return (
    previous === next ||
    (previous.id === next.id &&
      previous.isUnread === next.isUnread &&
      previous.projectGroupId === next.projectGroupId &&
      previous.executionHostId === next.executionHostId &&
      previous.connectionId === next.connectionId &&
      sameCreatorProvenance(previous.creatorProvenance, next.creatorProvenance))
  )
}

function sameFolderInputs(previous: AppState, next: AppState): boolean {
  const previousFolders = selectFolderWorkspaces(previous)
  const nextFolders = selectFolderWorkspaces(next)
  return (
    previous.projectGroups === next.projectGroups &&
    (previousFolders === nextFolders ||
      (previousFolders.length === nextFolders.length &&
        nextFolders.every((folder, index) => sameBadgeFolder(previousFolders[index]!, folder))))
  )
}

type BucketCount = { bucket: readonly Worktree[] } & BucketUnread
type WorktreeCountScope = Parameters<typeof countUnreadWorktreesInBucket>[1]

function samePairings(
  previous: ReadonlyMap<string, string> | null,
  next: ReadonlyMap<string, string> | null
): boolean {
  if (previous === next) {
    return true
  }
  if (!previous || !next || previous.size !== next.size) {
    return false
  }
  for (const [environmentId, deviceId] of next) {
    if (previous.get(environmentId) !== deviceId) {
      return false
    }
  }
  return true
}

/** Subscribe the Dock sync to the badge integer. Activity stamps and host health live in their own slots, so those writes leave every input here unchanged; addressed worktree writes update only the changed repo keys. */
export function createUnreadBadgeCountSelector(): (
  state: AppState,
  relayedWslCopies?: RelayedWslCopies,
  relayedWslHosts?: ReadonlyMap<string, RelayedWslHostView>
) => number {
  let previousCopies: RelayedWslCopies | undefined
  let previousRelayedHosts: ReadonlyMap<string, RelayedWslHostView> | undefined
  let previousState: AppState | undefined
  let pairingSlot: PairedDeviceIds | null = null
  let pairings: ReadonlyMap<string, string> | null = null
  const bucketCounts = new Map<string, BucketCount>()
  const ownedElsewhereByRepo = new Map<string, readonly Worktree[]>()
  const keptCountByRepo = new Map<string, number>()
  let cachedChildrenByParent: ReadonlyMap<string, readonly Worktree[]> | null = null
  const shownByIdentity = new Map<string, boolean>()
  let worktreeCount = 0
  let keptParentCount = 0
  let folderCount = 0

  return (state, relayedWslCopies, relayedWslHosts) => {
    const previous = previousState
    const statePairingSlot = state.hideWorkspacesFromOtherDevices
      ? state.pairedDeviceIdByEnvironmentId
      : null
    let pairingsChanged = false
    if (statePairingSlot !== pairingSlot) {
      // Why by content: a catalog edit that keeps every device id must not recount rows.
      const next = statePairingSlot?.resolve() ?? null
      pairingsChanged = !samePairings(pairings, next)
      pairingSlot = statePairingSlot
      pairings = next
    }
    const hasHiddenHosts = (state.settings?.hiddenExecutionHostIds?.length ?? 0) > 0
    const relayedHosts = hasHiddenHosts ? (relayedWslHosts ?? relayedWslHostsSnapshot()) : undefined
    const scopeStale =
      previous === undefined ||
      pairingsChanged ||
      previousCopies !== relayedWslCopies ||
      previousRelayedHosts !== relayedHosts ||
      !sameHostScope(previous, state)
    previousCopies = relayedWslCopies
    previousRelayedHosts = relayedHosts
    const reposStale = previous === undefined || scopeStale || previous.repos !== state.repos
    const worktreesStale =
      previous === undefined ||
      reposStale ||
      selectWorktreesByRepo(previous) !== selectWorktreesByRepo(state)
    const previousFolders = previous ? selectFolderWorkspaces(previous) : undefined
    const nextFolders = selectFolderWorkspaces(state)
    const foldersStale = previous === undefined || scopeStale || !sameFolderInputs(previous, state)
    const trackLineageGraph = cachedChildrenByParent !== null
    const lineageMetaStale =
      trackLineageGraph &&
      previous !== undefined &&
      isLineageMetadataInvalidated(previous, state, previousFolders, nextFolders)
    let lineageGraphStale = reposStale || lineageMetaStale
    let changedOwnedElsewhereRepos: string[] | null = null
    let scope: WorktreeCountScope | null = null
    // Why lazy: an unchanged write builds no host scope.
    const scopeOf = (): WorktreeCountScope =>
      (scope ??= {
        repoMap: getIndexedRepoMap(state.repos),
        visibleHostIds: getVisibleWorkspaceHostIdSet(state),
        hiddenHostIds: readHiddenExecutionHostIdSet(state),
        defaultHostId: getSettingsFocusedExecutionHostId(state.settings),
        hiddenOtherDevicePairings: pairings,
        relayedWslCopies
      })
    if (worktreesStale || foldersStale) {
      if (worktreesStale) {
        const buckets = selectWorktreesByRepo(state)
        const changes =
          !reposStale && previous !== undefined
            ? readRecordChanges(buckets, selectWorktreesByRepo(previous))
            : null
        if (changes?.kind === 'addressed') {
          // Why addressed: an unread flip touches only its changed repo keys without walking every repo bucket.
          for (const repoId of changes.keys) {
            const prior = bucketCounts.get(repoId)
            const bucket = Object.hasOwn(buckets, repoId) ? buckets[repoId] : undefined
            if (!bucket) {
              if (prior) {
                worktreeCount -= prior.count
                bucketCounts.delete(repoId)
                ownedElsewhereByRepo.delete(repoId)
                if (prior.ownedElsewhere.length > 0) {
                  ;(changedOwnedElsewhereRepos ??= []).push(repoId)
                }
                if (trackLineageGraph && prior.bucket.length > 0) {
                  lineageGraphStale = true
                }
              }
              continue
            }
            if (prior?.bucket === bucket) {
              continue
            }
            if (prior) {
              worktreeCount -= prior.count
            }
            const cached = { bucket, ...countUnreadWorktreesInBucket(bucket, scopeOf()) }
            bucketCounts.set(repoId, cached)
            worktreeCount += cached.count
            if (cached.ownedElsewhere.length > 0) {
              ownedElsewhereByRepo.set(repoId, cached.ownedElsewhere)
            } else {
              ownedElsewhereByRepo.delete(repoId)
            }
            if (
              !sameOwnedElsewhere(
                prior?.ownedElsewhere ?? NOT_OWNED_ELSEWHERE,
                cached.ownedElsewhere
              )
            ) {
              ;(changedOwnedElsewhereRepos ??= []).push(repoId)
            }
            if (
              trackLineageGraph &&
              !lineageGraphStale &&
              !sameBucketLineageVisibility(prior?.bucket, bucket)
            ) {
              lineageGraphStale = true
            }
          }
        } else {
          if (reposStale) {
            bucketCounts.clear()
            ownedElsewhereByRepo.clear()
          }
          let total = 0
          let bucketTotal = 0
          // Why in place: an unannotated write still reuses unchanged bucket counts unallocated.
          for (const repoId in buckets) {
            if (!Object.hasOwn(buckets, repoId)) {
              continue
            }
            const bucket = buckets[repoId]
            if (!bucket) {
              continue
            }
            bucketTotal += 1
            let cached = bucketCounts.get(repoId)
            if (cached?.bucket !== bucket) {
              cached = { bucket, ...countUnreadWorktreesInBucket(bucket, scopeOf()) }
              bucketCounts.set(repoId, cached)
            }
            total += cached.count
            if (cached.ownedElsewhere.length > 0) {
              ownedElsewhereByRepo.set(repoId, cached.ownedElsewhere)
            } else {
              ownedElsewhereByRepo.delete(repoId)
            }
          }
          if (bucketCounts.size !== bucketTotal) {
            for (const repoId of bucketCounts.keys()) {
              if (!Object.hasOwn(buckets, repoId) || !buckets[repoId]) {
                bucketCounts.delete(repoId)
                ownedElsewhereByRepo.delete(repoId)
              }
            }
          }
          worktreeCount = total
          lineageGraphStale = true
        }
      }
      if (foldersStale) {
        folderCount = countUnreadFolderRows({
          folders: nextFolders,
          projectGroups: state.projectGroups,
          visibleHostIds: scopeOf().visibleHostIds,
          hiddenHostIds: scopeOf().hiddenHostIds,
          defaultHostId: scopeOf().defaultHostId,
          hiddenOtherDevicePairings: pairings,
          relayedWslCopies
        })
      }
    }
    if (lineageGraphStale) {
      cachedChildrenByParent = null
      shownByIdentity.clear()
      keptCountByRepo.clear()
      keptParentCount = 0
    }
    const updateRepoKeptCount = (
      repoId: string,
      childrenByParent: ReadonlyMap<string, readonly Worktree[]>
    ): void => {
      keptParentCount -= keptCountByRepo.get(repoId) ?? 0
      const rows = ownedElsewhereByRepo.get(repoId)
      const kept = rows
        ? countUnreadParentsKeptByChildren(rows, childrenByParent, scopeOf(), shownByIdentity)
        : 0
      if (kept > 0) {
        keptCountByRepo.set(repoId, kept)
        keptParentCount += kept
      } else {
        keptCountByRepo.delete(repoId)
      }
    }
    // Why cached graph: unread flips on hidden parents do not change lineage structure or row visibility.
    if (ownedElsewhereByRepo.size === 0) {
      keptCountByRepo.clear()
      keptParentCount = 0
    } else if (cachedChildrenByParent === null) {
      cachedChildrenByParent = selectSidebarChildrenByParentIdentity(
        state,
        state.runtimeStatusByEnvironmentId
      )
      for (const repoId of ownedElsewhereByRepo.keys()) {
        updateRepoKeptCount(repoId, cachedChildrenByParent)
      }
    } else if (changedOwnedElsewhereRepos !== null) {
      for (const repoId of changedOwnedElsewhereRepos) {
        updateRepoKeptCount(repoId, cachedChildrenByParent)
      }
    }
    previousState = state
    return worktreeCount + keptParentCount + folderCount
  }
}
