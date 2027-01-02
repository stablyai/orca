import {
  canUseSharedPairedLocalSplitLayout,
  hydratedSeparateGroupsForMirror
} from '../../workspace-layout/server/paired-local-split-layout-controller'
import { isSeparatePairedSplitLayoutActiveForHost } from '../../workspace-layout/server/paired-local-split-layout-pending'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  isWebSessionBrowserPlacementGroupReserved,
  peekWebSessionBrowserPlacementGroup
} from '../../browser/placement/web-session-browser-placement'
import { peekWebSessionTerminalPlacementGroup } from '../../hosted-terminals/placement/web-session-terminal-placement'
import {
  reconcileClientOwnedTabPlacement,
  rekeyTabGroup
} from '../placement/web-session-client-owned-tab-placement'
import {
  buildMirroredHostGroups,
  collectHostPredecessors,
  placeUngroupedLinkedChats,
  retainClientPlacedMirroredTabs
} from '../placement/layout-groups'
import { sanitizeRecentTabIds, pushRecentTabId } from './state-equality-core'
import { keepSplitLandingPlacement } from '../placement/split-landing-placement'
import { prepareMergedBrowserGroupUpdates } from '../tab-projection/mirrored-browser-tab-dedupe'
import { isLoneEmptyRootGroup } from '@/store/slices/tabs/tab-group-state'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import { unplacedPairedDesktopTabs, withTabsInFirstGroup } from './unplaced-paired-desktop-tabs'

function withRestoredPlaces(
  validTabIds: ReadonlySet<string>,
  groups: readonly TabGroup[],
  tabs: readonly Tab[]
): Set<string> {
  const recordedIds = new Set(tabs.map((tab) => tab.id))
  const placedIds = groups.flatMap((group) => group.tabOrder)
  return new Set([...validTabIds, ...placedIds.filter((id) => !recordedIds.has(id))])
}

function resolveSeparateMirrorGroups(
  base: ReturnType<typeof prepareWebSessionTabsSnapshotUnified>
) {
  const { state, environmentId, worktreeId, options } = base
  const separate =
    options?.contentScope !== 'browser' &&
    options?.contentScope !== 'agent-session' &&
    isSeparatePairedSplitLayoutActiveForHost(state.settings, environmentId, worktreeId) &&
    canUseSharedPairedLocalSplitLayout(environmentId, worktreeId)
  const existing = state.groupsByWorktree[worktreeId] ?? []
  const persisted =
    separate && existing.length === 0
      ? hydratedSeparateGroupsForMirror(environmentId, worktreeId)
      : null
  return {
    separate,
    storedGroups: persisted?.groups ?? existing,
    activeGroupId: persisted?.activeGroupId ?? state.activeGroupIdByWorktree[worktreeId] ?? null,
    layout: persisted?.layout ?? state.layoutByWorktree[worktreeId] ?? null
  }
}

export function prepareWebSessionTabsSnapshotGroups(
  base: ReturnType<typeof prepareWebSessionTabsSnapshotUnified>
) {
  const {
    state,
    snapshot,
    environmentId,
    worktreeId,
    now,
    options,
    adoptsInitialHostGroups,
    directlyOpened,
    directlyOpenedWithIncomingGroup,
    hostGroupIdByTabId,
    terminalSurfaceTabs,
    mirroredBrowserTabs,
    mergedBrowserUnifiedTabIds,
    displacedEditorTabIds,
    mirroredEditorTabs,
    mirroredUnifiedIds,
    mirroredUnifiedTabs,
    nextUnifiedTabs,
    validUnifiedTabIds,
    nextActiveUnifiedTabId,
    retainedUnifiedTabs,
    targetGroupId,
    hostToLocalTabId,
    provisionalHandoffHostTabIds,
    existingTabIndex,
    honorSnapshotActiveFocus,
    intentUnifiedTabId,
    reservedEmptyPreviewFallbackTabId,
    currentUnifiedTabs
  } = base
  const mirrorGroups = resolveSeparateMirrorGroups(base)
  const currentGroups =
    displacedEditorTabIds.size === 0
      ? mirrorGroups.storedGroups
      : mirrorGroups.storedGroups.map((group) => rekeyTabGroup(group, displacedEditorTabIds))
  const { awaitsServerLayout, tabIds: unplacedTabIds } = unplacedPairedDesktopTabs(base)
  const keepsServerGroups = options?.keepsServerGroups === true && currentGroups.length > 0
  const pairedFrameKeepsRows =
    options?.contentScope === 'browser' &&
    currentGroups.length > 0 &&
    currentUnifiedTabs.length === validUnifiedTabIds.size &&
    currentUnifiedTabs.every((tab) => validUnifiedTabIds.has(tab.id))
  const { rekeys: mergedBrowserRekeyedTabIds, crossGroupFocusTabId } =
    prepareMergedBrowserGroupUpdates(
      currentGroups,
      state.activeGroupIdByWorktree[worktreeId],
      mergedBrowserUnifiedTabIds
    )
  const clientGroupIdByLocalTabId = new Map(
    mirroredBrowserTabs.flatMap((entry) =>
      entry.clientGroupId ? [[entry.unifiedTab.id, entry.clientGroupId]] : []
    )
  )
  // Existing client groups own placement: append unseen tabs, drop vanished tabs and honor explicit focus. Only first adoption takes host order/actives/layout.
  const clientOwnedPlacement = (() => {
    if (awaitsServerLayout) {
      return null
    }
    if (!nextUnifiedTabs && !keepsServerGroups && !pairedFrameKeepsRows) {
      return keepSplitLandingPlacement(state, worktreeId, currentGroups)
    }
    // preserveLocalLayout owns first adoption too; repair rendered leaves/groups or new tabs can land in invisible groups.
    const preserveLocal =
      options?.preserveLocalLayout === true || (mirrorGroups.separate && currentGroups.length > 0)
    if (!preserveLocal && (currentGroups.length === 0 || adoptsInitialHostGroups)) {
      return null
    }
    // Entity-identical local/provisional-to-mirror replacements are renames; preserve position and focus.
    const rekeyedTabIds = new Map<string, string>()
    for (const [provisionalTabId, hostTabId] of provisionalHandoffHostTabIds) {
      const mirroredId = toWebTerminalSurfaceTabId(hostTabId)
      if (mirroredId !== provisionalTabId) {
        rekeyedTabIds.set(provisionalTabId, mirroredId)
      }
    }
    for (const entry of mirroredEditorTabs) {
      const existing = existingTabIndex.getEditorUnifiedTab(entry.file.id, entry.hostTabId)
      if (existing && existing.id !== entry.unifiedTab.id) {
        rekeyedTabIds.set(existing.id, entry.unifiedTab.id)
      }
    }
    for (const [mergedTabId, targetTabId] of mergedBrowserRekeyedTabIds) {
      rekeyedTabIds.set(mergedTabId, targetTabId)
    }
    const knownGroupTabIds = new Set(
      currentGroups.flatMap((group) =>
        group.tabOrder.map((tabId) => rekeyedTabIds.get(tabId) ?? tabId)
      )
    )
    // Client placement intent repairs early adoption/lagging groups, but the row’s current clientGroupId wins after user moves.
    const placementMoves = mirroredBrowserTabs.flatMap((entry) => {
      const recordedGroupId = peekWebSessionBrowserPlacementGroup({
        environmentId,
        worktreeId,
        remotePageId: entry.remotePageId
      })
      if (!recordedGroupId) {
        return []
      }
      return [{ tabId: entry.unifiedTab.id, groupId: entry.clientGroupId ?? recordedGroupId }]
    })
    for (const parentTabId of new Set(terminalSurfaceTabs.map((tab) => tab.parentTabId))) {
      const recordedGroupId = peekWebSessionTerminalPlacementGroup({
        environmentId,
        worktreeId,
        hostTabId: parentTabId
      })
      if (recordedGroupId) {
        placementMoves.push({
          tabId: toWebTerminalSurfaceTabId(parentTabId),
          groupId: recordedGroupId
        })
      }
    }
    const hostPredecessor = mirrorGroups.separate
      ? new Map<string, string>()
      : collectHostPredecessors(
          snapshot,
          hostToLocalTabId,
          knownGroupTabIds,
          options?.contentScope === 'agent-session'
        )
    const fallbackGroup = mirrorGroups.activeGroupId ?? currentGroups[0]?.id ?? targetGroupId
    const adoptedTabs = mirroredUnifiedTabs
      .filter((tab) => !knownGroupTabIds.has(tab.id))
      .map((tab) => {
        const afterTabId = hostPredecessor.get(tab.id)
        return {
          tabId: tab.id,
          groupId:
            clientGroupIdByLocalTabId.get(tab.id) ??
            (mirrorGroups.separate ? fallbackGroup : tab.groupId),
          ...(afterTabId ? { afterTabId } : {})
        }
      })
    adoptedTabs.push(
      ...unplacedTabIds.map((tabId) => ({
        tabId,
        groupId: mirrorGroups.separate ? fallbackGroup : targetGroupId
      }))
    )
    if (pairedFrameKeepsRows && adoptedTabs.length === 0 && placementMoves.length === 0) {
      return {
        groups: currentGroups,
        activeGroupId: mirrorGroups.activeGroupId,
        layout: mirrorGroups.layout
      }
    }
    return reconcileClientOwnedTabPlacement({
      currentGroups,
      worktreeId,
      // An "ask me later" frame proves nothing gone, so restored places wait for the real one.
      validUnifiedTabIds: hostSnapshotAffirmsWorktreeContents(snapshot)
        ? validUnifiedTabIds
        : withRestoredPlaces(validUnifiedTabIds, currentGroups, currentUnifiedTabs),
      adoptedTabs,
      placementMoves,
      rekeyedTabIds,
      intentTabId: honorSnapshotActiveFocus
        ? (intentUnifiedTabId ?? crossGroupFocusTabId)
        : crossGroupFocusTabId,
      reservedEmptyGroupFallbackTabId: reservedEmptyPreviewFallbackTabId,
      currentActiveGroupId: mirrorGroups.activeGroupId,
      currentLayout: mirrorGroups.layout,
      isGroupReserved: (groupId) =>
        keepsServerGroups || isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId })
    })
  })()
  const adoptedGroups = (() => {
    if (clientOwnedPlacement || awaitsServerLayout) {
      return null
    }
    if (!nextUnifiedTabs || nextUnifiedTabs.length === 0) {
      return null
    }
    if (snapshot.tabGroups && snapshot.tabGroups.length > 0) {
      return buildMirroredHostGroups({
        currentGroups,
        hostGroups:
          adoptsInitialHostGroups && directlyOpened
            ? placeUngroupedLinkedChats(
                snapshot.tabGroups,
                snapshot.activeGroupId,
                directlyOpened,
                directlyOpenedWithIncomingGroup,
                hostGroupIdByTabId
              )
            : snapshot.tabGroups,
        hostToLocalTabId,
        mirroredUnifiedIds,
        nextActiveUnifiedTabId,
        now,
        validUnifiedTabIds,
        environmentId,
        worktreeId,
        clientGroupIdByLocalTabId
      })
    }
    const strippedGroups = retainClientPlacedMirroredTabs({
      groups: currentGroups,
      mirroredUnifiedIds,
      validUnifiedTabIds,
      clientGroupIdByLocalTabId,
      nextActiveUnifiedTabId
    })
    const target = strippedGroups.find((group) => group.id === targetGroupId) ?? {
      id: targetGroupId,
      worktreeId,
      activeTabId: null,
      tabOrder: [],
      recentTabIds: []
    }
    const targetOrder = [
      ...target.tabOrder.filter((tabId) => validUnifiedTabIds.has(tabId)),
      ...mirroredUnifiedTabs
        .filter((tab) => !clientGroupIdByLocalTabId.has(tab.id))
        .map((tab) => tab.id)
    ]
    const targetActiveTabId =
      nextActiveUnifiedTabId && targetOrder.includes(nextActiveUnifiedTabId)
        ? nextActiveUnifiedTabId
        : target.activeTabId && targetOrder.includes(target.activeTabId)
          ? target.activeTabId
          : (targetOrder[0] ?? null)
    const updatedTarget: TabGroup = {
      ...target,
      worktreeId,
      tabOrder: targetOrder,
      activeTabId: targetActiveTabId,
      recentTabIds: targetActiveTabId
        ? pushRecentTabId(sanitizeRecentTabIds(target.recentTabIds, targetOrder), targetActiveTabId)
        : []
    }
    const merged = strippedGroups.some((group) => group.id === targetGroupId)
      ? strippedGroups.map((group) => (group.id === targetGroupId ? updatedTarget : group))
      : [...strippedGroups, updatedTarget]
    return merged.filter(
      (group) =>
        group.id === targetGroupId ||
        group.tabOrder.length > 0 ||
        isWebSessionBrowserPlacementGroupReserved({
          worktreeId,
          groupId: group.id
        })
    )
  })()

  const nextGroups = (() => {
    if (clientOwnedPlacement) {
      return clientOwnedPlacement.groups
    }
    if (awaitsServerLayout) {
      return currentGroups.length > 0 ? currentGroups : null
    }
    // The host's first answer can come before its layout frames; it lists no root for an empty workspace.
    const keepsRoot =
      !adoptedGroups &&
      isLoneEmptyRootGroup(currentGroups, worktreeId) &&
      !isWebSessionTabsWorktreeRemovalFrame(snapshot)
    return withTabsInFirstGroup(keepsRoot ? currentGroups : adoptedGroups, unplacedTabIds, base)
  })()

  const nextTabBarOrder = (() => {
    const current = state.tabBarOrderByWorktree[worktreeId] ?? []
    const validTabBarIds = new Set([
      ...retainedUnifiedTabs.map((tab) => tab.id),
      ...mirroredUnifiedTabs.map((tab) => tab.id)
    ])
    const hostTabBarOrder =
      snapshot.tabGroups?.flatMap((group) =>
        group.tabOrder
          .map((tabId) => hostToLocalTabId.get(tabId))
          .filter((tabId): tabId is string => tabId !== undefined && validTabBarIds.has(tabId))
      ) ?? []
    const next: string[] = []
    const seen = new Set<string>()
    const push = (tabId: string): void => {
      if (validTabBarIds.has(tabId) && !seen.has(tabId)) {
        seen.add(tabId)
        next.push(tabId)
      }
    }
    // Why: snapshots can arrive after the client staged local browser tabs, so preserve visible order and only append new host tabs.
    for (const tabId of current) {
      push(mergedBrowserUnifiedTabIds.get(tabId) ?? displacedEditorTabIds.get(tabId) ?? tabId)
    }
    const hostOrMirroredOrder =
      hostTabBarOrder.length > 0 ? hostTabBarOrder : mirroredUnifiedTabs.map((tab) => tab.id)
    for (const tabId of hostOrMirroredOrder) {
      push(tabId)
    }
    if (hostTabBarOrder.length > 0 && directlyOpened) {
      for (const { unifiedTab } of directlyOpened.values()) {
        push(unifiedTab.id)
      }
    }
    return next
  })()
  return {
    ...base,
    currentGroups,
    clientGroupIdByLocalTabId,
    clientOwnedPlacement,
    placesWaitingTabs: !awaitsServerLayout && unplacedTabIds.length > 0,
    nextGroups,
    nextTabBarOrder
  }
}
