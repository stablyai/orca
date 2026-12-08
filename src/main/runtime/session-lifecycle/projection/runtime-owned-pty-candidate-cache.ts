// Incremental cache of worktrees holding serve/SSH-owned PTYs in a WorkspaceSessionState.

import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { patchDeltaWorktreeKeysBetween } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-patch-lineage'

type CandidateCacheSlot = {
  session: WorkspaceSessionState
  cachedTabs: WorkspaceSessionState['tabsByWorktree']
  cachedLayouts: WorkspaceSessionState['terminalLayoutsByTabId']
  matchingWorktrees: Set<string>
}

function worktreeHasServeOrSshPty(
  session: WorkspaceSessionState,
  worktreeId: string,
  isServeOrSsh: (ptyId: string | null | undefined) => boolean
): boolean {
  const tabs = session.tabsByWorktree?.[worktreeId]
  if (!tabs) {
    return false
  }
  for (const tab of tabs) {
    if (isServeOrSsh(tab.ptyId)) {
      return true
    }
    const leafPtyIds = session.terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId
    if (leafPtyIds) {
      for (const ptyId of Object.values(leafPtyIds)) {
        if (isServeOrSsh(ptyId)) {
          return true
        }
      }
    }
  }
  return false
}

/** Tracks worktrees with serve/SSH PTY bindings across scoped session edits without whole-session scans. */
export class RuntimeOwnedPtyCandidateCache {
  private slot: CandidateCacheSlot | null = null

  getMatchingWorktrees(
    session: WorkspaceSessionState,
    matchesWorktree: (
      worktreeId: string,
      tabs: WorkspaceSessionState['tabsByWorktree'][string]
    ) => boolean
  ): ReadonlySet<string> {
    const tabsByWorktree = session.tabsByWorktree ?? {}
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      const matching = new Set<string>()
      for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
        if (matchesWorktree(worktreeId, tabs)) {
          matching.add(worktreeId)
        }
      }
      return matching
    }
    const existing = this.slot
    if (existing) {
      if (
        existing.session === session ||
        (existing.cachedTabs === session.tabsByWorktree &&
          existing.cachedLayouts === session.terminalLayoutsByTabId)
      ) {
        existing.session = session
        return existing.matchingWorktrees
      }
      const deltaKeys = patchDeltaWorktreeKeysBetween(existing.session, session)
      if (deltaKeys !== null) {
        for (const worktreeId of deltaKeys) {
          const tabs = tabsByWorktree[worktreeId]
          if (tabs && matchesWorktree(worktreeId, tabs)) {
            existing.matchingWorktrees.add(worktreeId)
          } else {
            existing.matchingWorktrees.delete(worktreeId)
          }
        }
        this.slot = {
          session,
          cachedTabs: session.tabsByWorktree,
          cachedLayouts: session.terminalLayoutsByTabId,
          matchingWorktrees: existing.matchingWorktrees
        }
        return existing.matchingWorktrees
      }
    }
    const matchingWorktrees = new Set<string>()
    for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
      if (matchesWorktree(worktreeId, tabs)) {
        matchingWorktrees.add(worktreeId)
      }
    }
    this.slot = {
      session,
      cachedTabs: session.tabsByWorktree,
      cachedLayouts: session.terminalLayoutsByTabId,
      matchingWorktrees
    }
    return matchingWorktrees
  }

  hasServeOrSshPty(
    session: WorkspaceSessionState,
    isServeOrSsh: (ptyId: string | null | undefined) => boolean
  ): boolean {
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      return Object.keys(session.tabsByWorktree ?? {}).some((worktreeId) =>
        worktreeHasServeOrSshPty(session, worktreeId, isServeOrSsh)
      )
    }
    return (
      this.getMatchingWorktrees(session, (worktreeId) =>
        worktreeHasServeOrSshPty(session, worktreeId, isServeOrSsh)
      ).size > 0
    )
  }

  /** Returns worktreeIds matching runtime-owned PTYs or recent expired SSH leases without scanning all worktrees. */
  getCandidateWorktreeIds(
    session: WorkspaceSessionState,
    matchesWithoutExpired: (
      worktreeId: string,
      tabs: WorkspaceSessionState['tabsByWorktree'][string]
    ) => boolean,
    matchesWithExpired: (
      worktreeId: string,
      tabs: WorkspaceSessionState['tabsByWorktree'][string]
    ) => boolean,
    expiredLeaseTabIdsByWorktree?: ReadonlyMap<string, ReadonlySet<string | undefined>>
  ): Iterable<string> {
    const matching = this.getMatchingWorktrees(session, matchesWithoutExpired)
    if (!expiredLeaseTabIdsByWorktree || expiredLeaseTabIdsByWorktree.size === 0) {
      return matching
    }
    const tabsByWorktree = session.tabsByWorktree ?? {}
    let combined: Set<string> | null = null
    for (const worktreeId of expiredLeaseTabIdsByWorktree.keys()) {
      if (matching.has(worktreeId)) {
        continue
      }
      const tabs = tabsByWorktree[worktreeId]
      if (tabs && matchesWithExpired(worktreeId, tabs)) {
        combined ??= new Set(matching)
        combined.add(worktreeId)
      }
    }
    return combined ?? matching
  }

  hasCandidate(
    session: WorkspaceSessionState,
    isServeOrSsh: (ptyId: string | null | undefined) => boolean,
    getExpiredLeaseTabIdsByWorktree: () => ReadonlyMap<string, ReadonlySet<string | undefined>>
  ): boolean {
    if (this.hasServeOrSshPty(session, isServeOrSsh)) {
      return true
    }
    const expired = getExpiredLeaseTabIdsByWorktree()
    if (expired.size === 0) {
      return false
    }
    for (const [worktreeId, tabIds] of expired) {
      const tabs = session.tabsByWorktree?.[worktreeId]
      if (tabs?.some((tab) => tabIds.has(tab.id))) {
        return true
      }
    }
    return false
  }
}

const EMPTY_EXPIRED_SSH_LEASES: ReadonlyMap<string, ReadonlySet<string | undefined>> = new Map()

/** Per-partition cache wrapper for RuntimeWorkspaceSessionController.getHydrationTargets. */
export class PartitionRuntimeOwnedPtyCandidateCache {
  private readonly byHostId = new Map<string, RuntimeOwnedPtyCandidateCache>()

  getWorktreeIdsForPartition(
    hostId: string,
    session: WorkspaceSessionState,
    includeAll: boolean,
    hasCandidate: (
      session: WorkspaceSessionState,
      worktreeId: string,
      tabs: WorkspaceSessionState['tabsByWorktree'][string],
      expiredLeaseTabIdsByWorktree?: ReadonlyMap<string, ReadonlySet<string | undefined>>
    ) => boolean,
    expiredLeaseTabIdsByWorktree?: ReadonlyMap<string, ReadonlySet<string | undefined>>
  ): Iterable<string> {
    if (includeAll) {
      return Object.keys(session.tabsByWorktree ?? {})
    }
    if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
      const matched: string[] = []
      for (const [worktreeId, tabs] of Object.entries(session.tabsByWorktree ?? {})) {
        if (hasCandidate(session, worktreeId, tabs, expiredLeaseTabIdsByWorktree)) {
          matched.push(worktreeId)
        }
      }
      return matched
    }
    let cache = this.byHostId.get(hostId)
    if (!cache) {
      cache = new RuntimeOwnedPtyCandidateCache()
      this.byHostId.set(hostId, cache)
    }
    return cache.getCandidateWorktreeIds(
      session,
      (worktreeId, tabs) => hasCandidate(session, worktreeId, tabs, EMPTY_EXPIRED_SSH_LEASES),
      (worktreeId, tabs) => hasCandidate(session, worktreeId, tabs, expiredLeaseTabIdsByWorktree),
      expiredLeaseTabIdsByWorktree
    )
  }
}
