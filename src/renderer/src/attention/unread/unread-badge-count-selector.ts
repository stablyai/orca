import type { PairedDeviceIds } from '@/store/slices/runtime-status/paired-device-id-slot'
import { getVisibleWorkspaceHostIdSet } from '@/components/sidebar/worktree-list/listing/visible-worktree-host-scope'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  indexHiddenProjects,
  projectsHiddenHostsRevision
} from '../../../../shared/project/catalog/hidden-projects'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { RelayedWslCopies } from '../../../../shared/remote-runtime/relay/relayed-wsl-listed-copies'
import type { AppState } from '@/store/types'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import {
  countUnreadFolderRows,
  countUnreadRowsKeptByLineage,
  countUnreadThreadHomes,
  countUnreadWorktreesInBucket,
  createOpenUnreadThreadHomeReader,
  indexUnreadBadgeLineage,
  NO_HIDDEN_UNREAD,
  type BucketUnread,
  type UnreadBadgeLineage
} from './unread-badge-count'
import {
  isLineageMetadataInvalidated,
  sameBucketLineageVisibility,
  sameCreatorProvenance,
  sameHiddenUnread
} from './unread-badge-lineage-invalidation'
import { sidebarParentIdentityReader } from './unread-badge-parent-identities'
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
  relayedWslCopies?: RelayedWslCopies
) => number {
  let previousCopies: RelayedWslCopies | undefined
  let previousState: AppState | undefined
  let pairingSlot: PairedDeviceIds | null = null
  let pairings: ReadonlyMap<string, string> | null = null
  const bucketCounts = new Map<string, BucketCount>()
  const hiddenUnreadByRepo = new Map<string, readonly Worktree[]>()
  const keptCountByRepo = new Map<string, number>()
  let cachedLineage: UnreadBadgeLineage | null = null
  let hiddenHostsRevision = projectsHiddenHostsRevision()
  const shownByIdentity = new Map<string, boolean>()
  let worktreeCount = 0
  let keptRowCount = 0
  let folderCount = 0
  const readOpenUnreadThreadHomes = createOpenUnreadThreadHomeReader()
  let previousThreadHomes = ''

  return (state, relayedWslCopies) => {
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
    const scopeStale =
      previous === undefined ||
      pairingsChanged ||
      previousCopies !== relayedWslCopies ||
      hiddenHostsRevision !== projectsHiddenHostsRevision() ||
      !sameHostScope(previous, state)
    previousCopies = relayedWslCopies
    hiddenHostsRevision = projectsHiddenHostsRevision()
    const reposStale = previous === undefined || scopeStale || previous.repos !== state.repos
    const worktreesStale =
      previous === undefined ||
      reposStale ||
      selectWorktreesByRepo(previous) !== selectWorktreesByRepo(state)
    const previousFolders = previous ? selectFolderWorkspaces(previous) : undefined
    const nextFolders = selectFolderWorkspaces(state)
    const threadHomes = readOpenUnreadThreadHomes(state)
    const foldersStale =
      previous === undefined ||
      scopeStale ||
      threadHomes !== previousThreadHomes ||
      !sameFolderInputs(previous, state)
    previousThreadHomes = threadHomes
    const trackLineageGraph = cachedLineage !== null
    const lineageMetaStale =
      trackLineageGraph &&
      previous !== undefined &&
      isLineageMetadataInvalidated(previous, state, previousFolders, nextFolders)
    let lineageGraphStale = reposStale || lineageMetaStale
    let changedHiddenUnreadRepos: string[] | null = null
    let scope: WorktreeCountScope | null = null
    // Why lazy: an unchanged write builds no host scope.
    const scopeOf = (): WorktreeCountScope => {
      if (!scope) {
        const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
        scope = {
          repoMap: getIndexedRepoMap(state.repos),
          visibleHostIds: getVisibleWorkspaceHostIdSet(state),
          defaultHostId,
          hiddenOtherDevicePairings: pairings,
          hiddenProjects: indexHiddenProjects(state.repos, defaultHostId),
          relayedWslCopies
        }
      }
      return scope
    }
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
                hiddenUnreadByRepo.delete(repoId)
                if (prior.hiddenUnread.length > 0) {
                  ;(changedHiddenUnreadRepos ??= []).push(repoId)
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
            if (cached.hiddenUnread.length > 0) {
              hiddenUnreadByRepo.set(repoId, cached.hiddenUnread)
            } else {
              hiddenUnreadByRepo.delete(repoId)
            }
            if (!sameHiddenUnread(prior?.hiddenUnread ?? NO_HIDDEN_UNREAD, cached.hiddenUnread)) {
              ;(changedHiddenUnreadRepos ??= []).push(repoId)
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
            hiddenUnreadByRepo.clear()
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
            if (cached.hiddenUnread.length > 0) {
              hiddenUnreadByRepo.set(repoId, cached.hiddenUnread)
            } else {
              hiddenUnreadByRepo.delete(repoId)
            }
          }
          if (bucketCounts.size !== bucketTotal) {
            for (const repoId of bucketCounts.keys()) {
              if (!Object.hasOwn(buckets, repoId) || !buckets[repoId]) {
                bucketCounts.delete(repoId)
                hiddenUnreadByRepo.delete(repoId)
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
          defaultHostId: scopeOf().defaultHostId,
          hiddenOtherDevicePairings: pairings,
          relayedWslCopies
        })
        if (threadHomes) {
          folderCount += countUnreadThreadHomes(state, scopeOf())
        }
      }
    }
    if (lineageGraphStale) {
      cachedLineage = null
      shownByIdentity.clear()
      keptCountByRepo.clear()
      keptRowCount = 0
    }
    const updateRepoKeptCount = (repoId: string, lineage: UnreadBadgeLineage): void => {
      keptRowCount -= keptCountByRepo.get(repoId) ?? 0
      const rows = hiddenUnreadByRepo.get(repoId)
      const kept = rows
        ? countUnreadRowsKeptByLineage(rows, lineage, scopeOf(), shownByIdentity)
        : 0
      if (kept > 0) {
        keptCountByRepo.set(repoId, kept)
        keptRowCount += kept
      } else {
        keptCountByRepo.delete(repoId)
      }
    }
    // Why cached graph: unread flips on hidden parents do not change lineage structure or row visibility.
    if (hiddenUnreadByRepo.size === 0) {
      keptCountByRepo.clear()
      keptRowCount = 0
    } else if (cachedLineage === null) {
      cachedLineage = indexUnreadBadgeLineage(
        selectSidebarChildrenByParentIdentity(state, state.runtimeStatusByEnvironmentId),
        sidebarParentIdentityReader(state),
        getIndexedAllWorktrees(selectWorktreesByRepo(state)),
        scopeOf()
      )
      for (const repoId of hiddenUnreadByRepo.keys()) {
        updateRepoKeptCount(repoId, cachedLineage)
      }
    } else if (changedHiddenUnreadRepos !== null) {
      for (const repoId of changedHiddenUnreadRepos) {
        updateRepoKeptCount(repoId, cachedLineage)
      }
    }
    previousState = state
    return worktreeCount + keptRowCount + folderCount
  }
}
