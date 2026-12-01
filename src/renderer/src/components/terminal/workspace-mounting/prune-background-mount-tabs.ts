import { carryActivationAdmissionDrained } from './activation-deferred-tab-admission'

type PrunedWorktreeSnapshot = {
  tabs: readonly { id: string }[] | undefined
  allowed: ReadonlySet<string>
  deferred: ReadonlySet<string> | undefined
}

type PruneClosedTabsCache = {
  lastTabRecord: Record<string, readonly { id: string }[]>
  byWorktree: Map<string, PrunedWorktreeSnapshot>
}

const pruneClosedTabsCacheByRestrictions = new WeakMap<
  Map<string, ReadonlySet<string>>,
  PruneClosedTabsCache
>()

/** Prune closed tabs without dropping whole-worktree or unrestricted mounts. */
export function pruneClosedBackgroundMountTabs(
  restrictions: Map<string, ReadonlySet<string>>,
  mountedWorktreeIds: Set<string>,
  tabsByWorktree: Record<string, readonly { id: string }[]>,
  deferredMountTabIdsByWorktree?: Map<string, ReadonlySet<string>>
): boolean {
  let cache = pruneClosedTabsCacheByRestrictions.get(restrictions)
  if (restrictions.size === 0) {
    if (cache) {
      cache.lastTabRecord = tabsByWorktree
      cache.byWorktree.clear()
    }
    return false
  }
  const sameTabsRecord = cache !== undefined && cache.lastTabRecord === tabsByWorktree
  if (!cache) {
    cache = { lastTabRecord: tabsByWorktree, byWorktree: new Map() }
    pruneClosedTabsCacheByRestrictions.set(restrictions, cache)
  } else {
    cache.lastTabRecord = tabsByWorktree
  }
  const byWorktree = cache.byWorktree
  if (byWorktree.size > restrictions.size) {
    for (const cachedWorktreeId of byWorktree.keys()) {
      if (!restrictions.has(cachedWorktreeId)) {
        byWorktree.delete(cachedWorktreeId)
      }
    }
  }
  let changed = false
  for (const [worktreeId, tabIds] of restrictions) {
    const deferred = deferredMountTabIdsByWorktree?.get(worktreeId)
    const cached = byWorktree.get(worktreeId)
    // Skip unchanged owners before reading buckets or allocating filter sets.
    if (sameTabsRecord && cached && cached.allowed === tabIds && cached.deferred === deferred) {
      continue
    }
    const worktreeTabs = tabsByWorktree[worktreeId]
    if (
      cached &&
      cached.tabs === worktreeTabs &&
      cached.allowed === tabIds &&
      cached.deferred === deferred
    ) {
      continue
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
      continue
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
      changed = true
      if (retainedDeferred && retainedDeferred.size > 0) {
        deferredMountTabIdsByWorktree?.set(worktreeId, retainedDeferred)
      } else {
        deferredMountTabIdsByWorktree?.delete(worktreeId)
        // No deferred tabs remain, so release the redundant activation restriction.
        restrictions.delete(worktreeId)
        byWorktree.delete(worktreeId)
        continue
      }
    }
    if (allAllowedLive) {
      byWorktree.set(worktreeId, {
        tabs: worktreeTabs,
        allowed: tabIds,
        deferred: retainedDeferred ?? undefined
      })
      continue
    }
    changed = true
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
  }
  return changed
}
