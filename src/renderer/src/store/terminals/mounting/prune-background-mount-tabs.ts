import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { carryActivationAdmissionDrained } from './activation-deferred-tab-admission'
import { BackgroundMountTabOwners, EMPTY_WORKTREE_IDS } from './background-mount-tab-owners'
import { preserveParkedWatcherOnEviction } from '@/store/terminals/parking/parked-watcher-eviction-preservation'

export { BackgroundMountTabOwners } from './background-mount-tab-owners'

type PrunedWorktreeSnapshot = {
  tabs: readonly { id: string }[] | undefined
  allowed: ReadonlySet<string>
  deferred: ReadonlySet<string> | undefined
}

type PruneClosedTabsCache = {
  lastTabRecord: Record<string, readonly { id: string }[]>
  lastDeferredMap: Map<string, ReadonlySet<string>> | undefined
  lastRestrictionsVersion: number
  lastDeferredVersion: number
  byWorktree: Map<string, PrunedWorktreeSnapshot>
}

const pruneClosedTabsCacheByRestrictions = new WeakMap<
  Map<string, ReadonlySet<string>>,
  PruneClosedTabsCache
>()

function isReadonlyStringArray(
  value: ReadonlySet<string> | readonly string[]
): value is readonly string[] {
  return Array.isArray(value)
}

function collectDirtyWorktreeIds(
  restrictionsDelta: ReadonlySet<string> | readonly string[],
  deferredDelta: ReadonlySet<string> | readonly string[],
  tabsDelta: ReadonlySet<string>
): Iterable<string> {
  const restrictionsCount = isReadonlyStringArray(restrictionsDelta)
    ? restrictionsDelta.length
    : restrictionsDelta.size
  const deferredCount = isReadonlyStringArray(deferredDelta)
    ? deferredDelta.length
    : deferredDelta.size
  const tabsCount = tabsDelta.size
  if (restrictionsCount === 0 && deferredCount === 0) {
    return tabsDelta
  }
  if (restrictionsCount === 0 && tabsCount === 0) {
    return deferredDelta
  }
  if (deferredCount === 0 && tabsCount === 0) {
    return restrictionsDelta
  }
  if (
    tabsCount === 0 &&
    restrictionsCount === 1 &&
    deferredCount === 1 &&
    isReadonlyStringArray(restrictionsDelta) &&
    isReadonlyStringArray(deferredDelta) &&
    restrictionsDelta[0] === deferredDelta[0]
  ) {
    return restrictionsDelta
  }
  const combined = new Set<string>()
  for (const worktreeId of restrictionsDelta) {
    combined.add(worktreeId)
  }
  for (const worktreeId of deferredDelta) {
    combined.add(worktreeId)
  }
  for (const worktreeId of tabsDelta) {
    combined.add(worktreeId)
  }
  return combined
}

function pruneWorktreeBackgroundMountTabs(
  worktreeId: string,
  tabIds: ReadonlySet<string>,
  restrictions: Map<string, ReadonlySet<string>>,
  mountedWorktreeIds: Set<string>,
  tabsByWorktree: Record<string, readonly { id: string }[]>,
  deferredMountTabIdsByWorktree: Map<string, ReadonlySet<string>> | undefined,
  byWorktree: Map<string, PrunedWorktreeSnapshot>,
  sameTabsRecord: boolean
): boolean {
  const deferred = deferredMountTabIdsByWorktree?.get(worktreeId)
  const cached = byWorktree.get(worktreeId)
  // Skip unchanged owners before reading buckets or allocating filter sets.
  if (sameTabsRecord && cached && cached.allowed === tabIds && cached.deferred === deferred) {
    return false
  }
  const worktreeTabs = tabsByWorktree[worktreeId]
  if (
    cached &&
    cached.tabs === worktreeTabs &&
    cached.allowed === tabIds &&
    cached.deferred === deferred
  ) {
    return false
  }
  const liveTabIds = new Set((worktreeTabs ?? []).map((tab) => tab.id))
  let allAllowedLive = true
  for (const tabId of tabIds) {
    if (!liveTabIds.has(tabId)) {
      allAllowedLive = false
      break
    }
  }
  let allDeferredLive = true
  if (deferred) {
    for (const tabId of deferred) {
      if (!liveTabIds.has(tabId)) {
        allDeferredLive = false
        break
      }
    }
  }
  if (allAllowedLive && allDeferredLive) {
    byWorktree.set(worktreeId, { tabs: worktreeTabs, allowed: tabIds, deferred })
    return false
  }
  const retained = allAllowedLive
    ? tabIds
    : new Set([...tabIds].filter((tabId) => liveTabIds.has(tabId)))
  const retainedDeferred = deferred
    ? allDeferredLive
      ? deferred
      : new Set([...deferred].filter((tabId) => liveTabIds.has(tabId)))
    : null
  if (!allDeferredLive) {
    if (retainedDeferred && retainedDeferred.size > 0) {
      deferredMountTabIdsByWorktree?.set(worktreeId, retainedDeferred)
    } else {
      deferredMountTabIdsByWorktree?.delete(worktreeId)
      // No deferred tabs remain, so release the redundant activation restriction.
      restrictions.delete(worktreeId)
      byWorktree.delete(worktreeId)
      return true
    }
  }
  if (allAllowedLive) {
    byWorktree.set(worktreeId, {
      tabs: worktreeTabs,
      allowed: tabIds,
      deferred: retainedDeferred ?? undefined
    })
    return true
  }
  if (retained.size === 0) {
    // Keep an empty-allowed activation mounted while deferred tabs still exist.
    if (retainedDeferred && retainedDeferred.size > 0) {
      restrictions.set(worktreeId, retained)
      carryActivationAdmissionDrained(tabIds, retained)
      byWorktree.set(worktreeId, {
        tabs: worktreeTabs,
        allowed: retained,
        deferred: retainedDeferred
      })
    } else {
      restrictions.delete(worktreeId)
      if (liveTabIds.size > 0 && mountedWorktreeIds.has(worktreeId)) {
        preserveParkedWatcherOnEviction(worktreeId)
      }
      mountedWorktreeIds.delete(worktreeId)
      byWorktree.delete(worktreeId)
    }
  } else {
    restrictions.set(worktreeId, retained)
    carryActivationAdmissionDrained(tabIds, retained)
    byWorktree.set(worktreeId, {
      tabs: worktreeTabs,
      allowed: retained,
      deferred: retainedDeferred ?? undefined
    })
  }
  return true
}

type MountTabIds = Map<string, ReadonlySet<string>>

/** -1 for a plain map, whose changes cannot be told. */
function ownerVersion(owners: MountTabIds | undefined): number {
  return owners instanceof BackgroundMountTabOwners ? owners.version : -1
}

/** Null when the changes are unknown, as for a plain map. */
function changedOwners(owners: MountTabIds | undefined, sinceVersion: number) {
  if (!owners) {
    return EMPTY_WORKTREE_IDS
  }
  return owners instanceof BackgroundMountTabOwners
    ? owners.readChangedWorktreeIdsSince(sinceVersion)
    : null
}

/** The worktrees to check since the last prune, or null when all must be checked. */
function worktreeIdsToCheck(
  cache: PruneClosedTabsCache,
  restrictions: MountTabIds,
  tabsByWorktree: Record<string, readonly { id: string }[]>,
  deferredMap: MountTabIds | undefined
): Iterable<string> | null {
  if (cache.lastDeferredMap !== deferredMap) {
    return null
  }
  const restrictionsDelta = changedOwners(restrictions, cache.lastRestrictionsVersion)
  const deferredDelta = changedOwners(deferredMap, cache.lastDeferredVersion)
  if (!restrictionsDelta || !deferredDelta) {
    return null
  }
  if (cache.lastTabRecord === tabsByWorktree) {
    return collectDirtyWorktreeIds(restrictionsDelta, deferredDelta, EMPTY_WORKTREE_IDS)
  }
  const tabChanges = readRecordChanges(tabsByWorktree, cache.lastTabRecord)
  if (tabChanges && tabChanges.kind !== 'addressed') {
    return null
  }
  return collectDirtyWorktreeIds(
    restrictionsDelta,
    deferredDelta,
    tabChanges?.keys ?? EMPTY_WORKTREE_IDS
  )
}

function dropUnrestricted(
  byWorktree: PruneClosedTabsCache['byWorktree'],
  restrictions: MountTabIds
): void {
  if (byWorktree.size > restrictions.size) {
    for (const worktreeId of byWorktree.keys()) {
      if (!restrictions.has(worktreeId)) {
        byWorktree.delete(worktreeId)
      }
    }
  }
}

/** Prune closed tabs without dropping whole-worktree or unrestricted mounts. */
export function pruneClosedBackgroundMountTabs(
  restrictions: MountTabIds,
  mountedWorktreeIds: Set<string>,
  tabsByWorktree: Record<string, readonly { id: string }[]>,
  deferredMountTabIdsByWorktree?: MountTabIds
): boolean {
  let cache = pruneClosedTabsCacheByRestrictions.get(restrictions)
  if (!cache) {
    if (restrictions.size === 0) {
      return false
    }
    // Version -1 is older than any change log, so the first prune checks every worktree.
    cache = {
      lastTabRecord: tabsByWorktree,
      lastDeferredMap: deferredMountTabIdsByWorktree,
      lastRestrictionsVersion: -1,
      lastDeferredVersion: -1,
      byWorktree: new Map()
    }
    pruneClosedTabsCacheByRestrictions.set(restrictions, cache)
  }

  const { byWorktree } = cache
  let changed = false
  if (restrictions.size === 0) {
    byWorktree.clear()
  } else {
    const sameTabsRecord = cache.lastTabRecord === tabsByWorktree
    const worktreeIds = worktreeIdsToCheck(
      cache,
      restrictions,
      tabsByWorktree,
      deferredMountTabIdsByWorktree
    )
    const prune = (worktreeId: string, tabIds: ReadonlySet<string>): void => {
      const pruned = pruneWorktreeBackgroundMountTabs(
        worktreeId,
        tabIds,
        restrictions,
        mountedWorktreeIds,
        tabsByWorktree,
        deferredMountTabIdsByWorktree,
        byWorktree,
        sameTabsRecord
      )
      changed ||= pruned
    }
    if (worktreeIds) {
      for (const worktreeId of worktreeIds) {
        const tabIds = restrictions.get(worktreeId)
        if (tabIds) {
          prune(worktreeId, tabIds)
        } else {
          byWorktree.delete(worktreeId)
        }
      }
    } else {
      for (const [worktreeId, tabIds] of restrictions) {
        prune(worktreeId, tabIds)
      }
      dropUnrestricted(byWorktree, restrictions)
    }
  }

  cache.lastTabRecord = tabsByWorktree
  cache.lastDeferredMap = deferredMountTabIdsByWorktree
  cache.lastRestrictionsVersion = ownerVersion(restrictions)
  cache.lastDeferredVersion = ownerVersion(deferredMountTabIdsByWorktree)
  return changed
}
