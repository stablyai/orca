import {
  buildTerminalPtyOwnershipMaps,
  classifyTerminalRetirementPtyForWorktree,
  collectPtyIdsForTab,
  getTerminalPtyOwnershipIdentity,
  type TerminalTabRetirementPlan,
  type TerminalTabRetirementState
} from './terminal-tab-retirement'
import type { TerminalHostOwnership } from '@/lib/workspace/ownership/terminal-worktree-route'

type TabLeafOwnershipIndex = {
  leafIdsByIdentity: Map<string, Set<string>>
  leafIdsByExactPty: Map<string, Set<string>>
}

export type TerminalPtyOwnershipIndex = {
  getTabWorktreeId: (tabId: string) => string | null
  hasOwnerInOtherTab: (identity: string, tabId: string) => boolean
  hasOwnerInSameTabOutsideLeaf: (
    identity: string,
    tabId: string,
    excludedLeafId?: string
  ) => boolean
  hasExactPtyInSameTabOutsideLeaf: (
    ptyId: string,
    tabId: string,
    excludedLeafId?: string
  ) => boolean
  hasExactPtyOwnerOutsidePane: (ptyId: string, tabId: string, excludedLeafId?: string) => boolean
  hasOwnerOutsidePane: (identity: string, tabId: string, excludedLeafId?: string) => boolean
  buildPaneRetirementPlan: (
    state: TerminalTabRetirementState,
    tabId: string,
    ptyId: string,
    identity: string
  ) => TerminalTabRetirementPlan
  retireLeaf: (
    state: TerminalTabRetirementState,
    tabId: string,
    leafId: string,
    identity: string,
    ptyId?: string | null
  ) => void
  retireTab: (tabId: string) => void
}

function hasOtherEntry(entries: ReadonlySet<string> | undefined, excluded?: string): boolean {
  if (!entries) {
    return false
  }
  return entries.size > (excluded && entries.has(excluded) ? 1 : 0)
}

function removeFromBucket(buckets: Map<string, Set<string>>, key: string, value: string): void {
  const bucket = buckets.get(key)
  if (!bucket) {
    return
  }
  bucket.delete(value)
  if (bucket.size === 0) {
    buckets.delete(key)
  }
}

/** Shared fleet-scale ownership snapshot so multi-leaf unmounted closes run in O(N + K) instead of O(K * N). */
export function createTerminalPtyOwnershipIndex(
  state: TerminalTabRetirementState
): TerminalPtyOwnershipIndex {
  const { liveTabs, ptyIdsByLiveTab, ownerTabIdsByIdentity } = buildTerminalPtyOwnershipMaps(state)
  const ownerTabIdsByExactPty = new Map<string, Set<string>>()
  for (const [tabId, ptyIds] of ptyIdsByLiveTab) {
    for (const ptyId of ptyIds) {
      let owners = ownerTabIdsByExactPty.get(ptyId)
      if (!owners) {
        ownerTabIdsByExactPty.set(ptyId, (owners = new Set()))
      }
      owners.add(tabId)
    }
  }
  const tabLeavesByTabId = new Map<string, TabLeafOwnershipIndex>()
  const preferredPtyByIdentityByTabId = new Map<string, Map<string, string>>()
  const providerOwnershipByWorktree = new Map<string, TerminalHostOwnership>()

  const getTabLeafIndex = (tabId: string): TabLeafOwnershipIndex => {
    let entry = tabLeavesByTabId.get(tabId)
    if (entry) {
      return entry
    }
    const leafIdsByIdentity = new Map<string, Set<string>>()
    const leafIdsByExactPty = new Map<string, Set<string>>()
    const owner = liveTabs.get(tabId)
    if (owner) {
      for (const [leafId, ptyId] of Object.entries(
        state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {}
      )) {
        if (!ptyId) {
          continue
        }
        const identity = getTerminalPtyOwnershipIdentity(state, ptyId, owner.worktreeId)
        const byIdentity = leafIdsByIdentity.get(identity) ?? new Set<string>()
        byIdentity.add(leafId)
        leafIdsByIdentity.set(identity, byIdentity)
        const byExact = leafIdsByExactPty.get(ptyId) ?? new Set<string>()
        byExact.add(leafId)
        leafIdsByExactPty.set(ptyId, byExact)
      }
    }
    entry = { leafIdsByIdentity, leafIdsByExactPty }
    tabLeavesByTabId.set(tabId, entry)
    return entry
  }

  const getTabPreferredPtyByIdentity = (
    currentState: TerminalTabRetirementState,
    tabId: string,
    worktreeId: string | null
  ): Map<string, string> => {
    let preferred = preferredPtyByIdentityByTabId.get(tabId)
    if (preferred) {
      return preferred
    }
    preferred = new Map<string, string>()
    const owner = liveTabs.get(tabId)
    const ptyIds =
      ptyIdsByLiveTab.get(tabId) ??
      collectPtyIdsForTab(currentState, tabId, owner?.rowPtyId ?? null)
    for (const candidate of ptyIds) {
      const candidateIdentity = getTerminalPtyOwnershipIdentity(currentState, candidate, worktreeId)
      if (!preferred.has(candidateIdentity)) {
        preferred.set(candidateIdentity, candidate)
      }
    }
    preferredPtyByIdentityByTabId.set(tabId, preferred)
    return preferred
  }

  const hasOwnerInOtherTab = (identity: string, tabId: string): boolean =>
    hasOtherEntry(ownerTabIdsByIdentity.get(identity), tabId)

  const hasExactPtyInOtherTab = (ptyId: string, tabId: string): boolean =>
    hasOtherEntry(ownerTabIdsByExactPty.get(ptyId), tabId)

  const hasOwnerInSameTabOutsideLeaf = (
    identity: string,
    tabId: string,
    excludedLeafId?: string
  ): boolean =>
    liveTabs.has(tabId) &&
    hasOtherEntry(getTabLeafIndex(tabId).leafIdsByIdentity.get(identity), excludedLeafId)

  const hasExactPtyInSameTabOutsideLeaf = (
    ptyId: string,
    tabId: string,
    excludedLeafId?: string
  ): boolean =>
    liveTabs.has(tabId) &&
    hasOtherEntry(getTabLeafIndex(tabId).leafIdsByExactPty.get(ptyId), excludedLeafId)

  return {
    getTabWorktreeId: (tabId) => liveTabs.get(tabId)?.worktreeId ?? null,
    hasOwnerInOtherTab,
    hasOwnerInSameTabOutsideLeaf,
    hasExactPtyInSameTabOutsideLeaf,
    hasExactPtyOwnerOutsidePane: (ptyId, tabId, excludedLeafId) =>
      hasExactPtyInOtherTab(ptyId, tabId) ||
      hasExactPtyInSameTabOutsideLeaf(ptyId, tabId, excludedLeafId),
    hasOwnerOutsidePane: (identity, tabId, excludedLeafId) =>
      hasOwnerInOtherTab(identity, tabId) ||
      hasOwnerInSameTabOutsideLeaf(identity, tabId, excludedLeafId),
    buildPaneRetirementPlan: (currentState, tabId, ptyId, identity) => {
      const worktreeId = liveTabs.get(tabId)?.worktreeId ?? null
      const candidatePtyId =
        getTabPreferredPtyByIdentity(currentState, tabId, worktreeId).get(identity) ?? ptyId
      const classified = classifyTerminalRetirementPtyForWorktree(
        currentState,
        candidatePtyId,
        worktreeId,
        providerOwnershipByWorktree
      )
      return {
        tabId,
        worktreeId,
        ptyIds: [ptyId],
        localOrSshPtyIds: classified.kind === 'local-or-ssh' ? [classified.ptyId] : [],
        runtimeTerminals: classified.kind === 'runtime' ? [classified.terminal] : [],
        cleanupOnlyPtyIds: [],
        sharedPtyIds: [],
        unroutablePtyIds: classified.kind === 'unroutable' ? [classified.ptyId] : []
      }
    },
    retireLeaf: (currentState, tabId, leafId, identity, ptyId) => {
      const tabLeaves = tabLeavesByTabId.get(tabId)
      if (tabLeaves) {
        removeFromBucket(tabLeaves.leafIdsByIdentity, identity, leafId)
        if (ptyId) {
          removeFromBucket(tabLeaves.leafIdsByExactPty, ptyId, leafId)
        }
      }
      const hasIdentitySibling = hasOwnerInSameTabOutsideLeaf(identity, tabId)
      const hasExactSibling = ptyId ? hasExactPtyInSameTabOutsideLeaf(ptyId, tabId) : true
      if (hasIdentitySibling && hasExactSibling) {
        return
      }
      const remainingTabPtyIds = [
        ...(currentState.ptyIdsByTabId[tabId] ?? []),
        currentState.lastKnownRelayPtyIdByTabId[tabId],
        currentState.deferredSshSessionIdsByTabId[tabId],
        currentState.pendingReconnectPtyIdByTabId[tabId]
      ]
      if (ptyId && !hasExactSibling && !remainingTabPtyIds.includes(ptyId)) {
        removeFromBucket(ownerTabIdsByExactPty, ptyId, tabId)
      }
      if (!hasIdentitySibling) {
        const worktreeId = liveTabs.get(tabId)?.worktreeId ?? null
        const stillOwnedByTabMetadata = remainingTabPtyIds.some(
          (candidate) =>
            Boolean(candidate) &&
            getTerminalPtyOwnershipIdentity(currentState, candidate!, worktreeId) === identity
        )
        if (!stillOwnedByTabMetadata) {
          removeFromBucket(ownerTabIdsByIdentity, identity, tabId)
        }
      }
    },
    retireTab: (tabId) => {
      const owner = liveTabs.get(tabId)
      const ptyIds = ptyIdsByLiveTab.get(tabId)
      liveTabs.delete(tabId)
      ptyIdsByLiveTab.delete(tabId)
      tabLeavesByTabId.delete(tabId)
      preferredPtyByIdentityByTabId.delete(tabId)
      if (!owner || !ptyIds) {
        return
      }
      for (const ptyId of ptyIds) {
        const identity = getTerminalPtyOwnershipIdentity(state, ptyId, owner.worktreeId)
        removeFromBucket(ownerTabIdsByIdentity, identity, tabId)
        removeFromBucket(ownerTabIdsByExactPty, ptyId, tabId)
      }
    }
  }
}
