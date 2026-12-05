import { adoptNewWorkerChat } from '../../local-structured-session-tabs-sync/worker-chat-adoption'
import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  isWebSessionBrowserPlacementGroupReserved,
  peekWebSessionBrowserPlacementGroup
} from '../../browser/placement/web-session-browser-placement'
import { peekWebSessionTerminalPlacementGroup } from '../../hosted-terminals/placement/web-session-terminal-placement'
import { reconcileClientOwnedTabPlacement } from '../placement/web-session-client-owned-tab-placement'
import {
  buildMirroredHostGroups,
  hostTabPredecessors,
  placeUngroupedLinkedChats,
  retainClientPlacedMirroredTabs
} from '../placement/layout-groups'
import { sanitizeRecentTabIds, pushRecentTabId } from './state-equality-core'
import { pruneTabGroupLayout } from '../placement/tab-group-layout-tree'
import type { WebSessionTabsSyncState } from '../state'
import { isSplitLandingGroup } from '../../../store/slices/tabs/split-landing-groups'
import { prepareMergedBrowserGroupUpdates } from '../tab-projection/mirrored-browser-tab-dedupe'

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
    reservedEmptyPreviewFallbackTabId
  } = base
  const currentGroups = state.groupsByWorktree[worktreeId] ?? []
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
    if (!nextUnifiedTabs) {
      return keepSplitLandingPlacement(state, worktreeId, currentGroups)
    }
    // preserveLocalLayout owns first adoption too; repair rendered leaves/groups or new tabs can land in invisible groups.
    if (!options?.preserveLocalLayout && (currentGroups.length === 0 || adoptsInitialHostGroups)) {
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
    const hostPredecessor = hostTabPredecessors(snapshot.tabGroups, hostToLocalTabId)
    let layoutState: Pick<
      typeof state,
      'groupsByWorktree' | 'layoutByWorktree' | 'activeGroupIdByWorktree'
    > = state
    const adoptedTabs = mirroredUnifiedTabs
      .filter((tab) => !knownGroupTabIds.has(tab.id))
      .map((tab) => {
        const notice = options?.workerChatPlacements?.get(tab.entityId)
        if (notice && tab.contentType === 'agent-session' && notice.worktreeId === worktreeId) {
          const adoption = adoptNewWorkerChat(state, layoutState, tab, notice)
          if (adoption) {
            layoutState = adoption.layout
            return { tabId: tab.id, groupId: adoption.groupId }
          }
        }
        const afterTabId = hostPredecessor.get(tab.id)
        return {
          tabId: tab.id,
          groupId: clientGroupIdByLocalTabId.get(tab.id) ?? tab.groupId,
          ...(afterTabId ? { afterTabId } : {})
        }
      })
    return reconcileClientOwnedTabPlacement({
      currentGroups: layoutState.groupsByWorktree[worktreeId] ?? currentGroups,
      worktreeId,
      validUnifiedTabIds,
      adoptedTabs,
      placementMoves,
      rekeyedTabIds,
      intentTabId: honorSnapshotActiveFocus
        ? (intentUnifiedTabId ?? crossGroupFocusTabId)
        : crossGroupFocusTabId,
      reservedEmptyGroupFallbackTabId: reservedEmptyPreviewFallbackTabId,
      currentActiveGroupId: state.activeGroupIdByWorktree[worktreeId] ?? null,
      currentLayout: layoutState.layoutByWorktree[worktreeId] ?? null,
      isGroupReserved: (groupId) =>
        isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId })
    })
  })()
  const nextGroups = (() => {
    if (clientOwnedPlacement) {
      return clientOwnedPlacement.groups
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
      push(mergedBrowserUnifiedTabIds.get(tabId) ?? tabId)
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
    nextGroups,
    nextTabBarOrder
  }
}

/** The host lists no tabs: a waiting split chooser is window content it never knew, so it alone fills the workspace. */
function keepSplitLandingPlacement(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  currentGroups: TabGroup[]
) {
  const marks = {
    groupsByWorktree: state.groupsByWorktree,
    splitLandingGroupIds: state.splitLandingGroupIds ?? {}
  }
  const groups = currentGroups.filter((group) => isSplitLandingGroup(marks, worktreeId, group))
  if (groups.length === 0) {
    return null
  }
  const keptIds = new Set(groups.map((group) => group.id))
  const focused = state.activeGroupIdByWorktree[worktreeId]
  return {
    groups,
    activeGroupId: focused && keptIds.has(focused) ? focused : groups[0].id,
    layout: pruneTabGroupLayout(state.layoutByWorktree[worktreeId], keptIds)
  }
}
