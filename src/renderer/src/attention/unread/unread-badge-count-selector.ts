import type { PairedDeviceIds } from '@/store/slices/runtime-status/paired-device-id-slot'
import { getVisibleWorkspaceHostIdSet } from '@/components/sidebar/worktree-list/listing/visible-worktree-host-scope'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { AppState } from '@/store/types'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  countUnreadFolderRows,
  countUnreadParentsKeptByChildren,
  countUnreadWorktreesInBucket,
  NOT_OWNED_ELSEWHERE,
  sameBucketLineageVisibility,
  sameOwnedElsewhere,
  type BucketUnread
} from './unread-badge-count'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** Inputs both counts read: which hosts the sidebar shows. */
function sameHostScope(previous: AppState, next: AppState): boolean {
  return (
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
      previous.creatorProvenance?.kind === next.creatorProvenance?.kind &&
      (previous.creatorProvenance?.kind !== 'paired-device' ||
        (next.creatorProvenance?.kind === 'paired-device' &&
          previous.creatorProvenance.deviceId === next.creatorProvenance.deviceId)))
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
export function createUnreadBadgeCountSelector(): (state: AppState) => number {
  let previousState: AppState | undefined
  let pairingSlot: PairedDeviceIds | null = null
  let pairings: ReadonlyMap<string, string> | null = null
  const bucketCounts = new Map<string, BucketCount>()
  const ownedElsewhereByRepo = new Map<string, readonly Worktree[]>()
  let worktreeCount = 0
  let keptParentCount = 0
  let folderCount = 0

  return (state) => {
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
    const scopeStale = previous === undefined || pairingsChanged || !sameHostScope(previous, state)
    const reposStale = previous === undefined || scopeStale || previous.repos !== state.repos
    const worktreesStale =
      previous === undefined ||
      reposStale ||
      selectWorktreesByRepo(previous) !== selectWorktreesByRepo(state)
    const foldersStale = previous === undefined || scopeStale || !sameFolderInputs(previous, state)
    let lineageWorktreesStale = false
    let scope: WorktreeCountScope | null = null
    // Why lazy: an unchanged write builds no host scope.
    const scopeOf = (): WorktreeCountScope =>
      (scope ??= {
        repoMap: getIndexedRepoMap(state.repos),
        visibleHostIds: getVisibleWorkspaceHostIdSet(state),
        defaultHostId: getSettingsFocusedExecutionHostId(state.settings),
        hiddenOtherDevicePairings: pairings
      })
    if (worktreesStale || foldersStale) {
      if (worktreesStale) {
        const buckets = selectWorktreesByRepo(state)
        const changes =
          !reposStale && previous !== undefined
            ? readRecordChanges(buckets, selectWorktreesByRepo(previous))
            : null
        if (changes?.kind === 'addressed') {
          const hadOwnedElsewhere = ownedElsewhereByRepo.size > 0
          // Why addressed: an unread flip touches only its changed repo keys without walking every repo bucket.
          for (const repoId of changes.keys) {
            const prior = bucketCounts.get(repoId)
            const bucket = Object.hasOwn(buckets, repoId) ? buckets[repoId] : undefined
            if (!bucket) {
              if (prior) {
                worktreeCount -= prior.count
                bucketCounts.delete(repoId)
                ownedElsewhereByRepo.delete(repoId)
                if (
                  hadOwnedElsewhere &&
                  (prior.ownedElsewhere.length > 0 || prior.bucket.length > 0)
                ) {
                  lineageWorktreesStale = true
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
              hadOwnedElsewhere &&
              !lineageWorktreesStale &&
              (!sameOwnedElsewhere(
                prior?.ownedElsewhere ?? NOT_OWNED_ELSEWHERE,
                cached.ownedElsewhere
              ) ||
                !sameBucketLineageVisibility(prior?.bucket, bucket))
            ) {
              lineageWorktreesStale = true
            }
          }
          if (!hadOwnedElsewhere && ownedElsewhereByRepo.size > 0) {
            lineageWorktreesStale = true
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
          lineageWorktreesStale = true
        }
      }
      if (foldersStale) {
        folderCount = countUnreadFolderRows({
          folders: selectFolderWorkspaces(state),
          projectGroups: state.projectGroups,
          visibleHostIds: scopeOf().visibleHostIds,
          defaultHostId: scopeOf().defaultHostId,
          hiddenOtherDevicePairings: pairings
        })
      }
    }
    // Why only with hidden unread rows: the lineage walk exists for them alone. Lineage can change without a
    // bucket write; host health cannot rerun it, as that write is hot.
    if (ownedElsewhereByRepo.size === 0) {
      keptParentCount = 0
    } else if (
      lineageWorktreesStale ||
      previous?.worktreeLineageById !== state.worktreeLineageById ||
      previous?.crossStoreLineageByStoreKey !== state.crossStoreLineageByStoreKey ||
      previous?.workspaceLineageByChildKey !== state.workspaceLineageByChildKey
    ) {
      const ownedElsewhere: Worktree[] = []
      for (const rows of ownedElsewhereByRepo.values()) {
        ownedElsewhere.push(...rows)
      }
      keptParentCount = countUnreadParentsKeptByChildren(
        ownedElsewhere,
        selectSidebarChildrenByParentIdentity(state, state.runtimeStatusByEnvironmentId),
        scopeOf()
      )
    }
    previousState = state
    return worktreeCount + keptParentCount + folderCount
  }
}
