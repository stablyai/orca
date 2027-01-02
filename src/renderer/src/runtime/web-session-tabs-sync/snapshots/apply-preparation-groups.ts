import type { TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import { isWebSessionBrowserPlacementGroupReserved } from '../../browser/placement/web-session-browser-placement'
import { rekeyTabGroup } from '../placement/web-session-client-owned-tab-placement'
import {
  buildMirroredHostGroups,
  placeUngroupedLinkedChats,
  retainClientPlacedMirroredTabs
} from '../placement/layout-groups'
import { sanitizeRecentTabIds, pushRecentTabId } from './state-equality-core'
import { placeTabsInClientGroups } from './client-group-placement'
import { prepareMergedBrowserGroupUpdates } from '../tab-projection/mirrored-browser-tab-dedupe'
import { isLoneEmptyRootGroup } from '@/store/slices/tabs/tab-group-state'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import { unplacedPairedDesktopTabs, withTabsInFirstGroup } from './unplaced-paired-desktop-tabs'

type UnifiedPreparation = ReturnType<typeof prepareWebSessionTabsSnapshotUnified>

/** The host's groups with this client's tab ids. When the host sends none, one group takes its tabs. */
function adoptHostGroups(
  base: UnifiedPreparation,
  currentGroups: TabGroup[],
  clientGroupIdByLocalTabId: Map<string, string>
): TabGroup[] | null {
  const {
    snapshot,
    environmentId,
    worktreeId,
    now,
    adoptsInitialHostGroups,
    directlyOpened,
    directlyOpenedWithIncomingGroup,
    hostGroupIdByTabId,
    mirroredUnifiedIds,
    nextUnifiedTabs,
    validUnifiedTabIds,
    nextActiveUnifiedTabId,
    hostToLocalTabId
  } = base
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
  return putMirroredTabsInTargetGroup(base, currentGroups, clientGroupIdByLocalTabId)
}

function putMirroredTabsInTargetGroup(
  {
    worktreeId,
    mirroredUnifiedIds,
    mirroredUnifiedTabs,
    validUnifiedTabIds,
    nextActiveUnifiedTabId,
    targetGroupId
  }: UnifiedPreparation,
  currentGroups: TabGroup[],
  clientGroupIdByLocalTabId: Map<string, string>
): TabGroup[] {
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
}

/** Keeps the order the user sees; only tabs new from the host go to the end. */
function orderTabBar({
  state,
  snapshot,
  worktreeId,
  directlyOpened,
  mergedBrowserUnifiedTabIds,
  displacedEditorTabIds,
  mirroredUnifiedTabs,
  retainedUnifiedTabs,
  hostToLocalTabId
}: UnifiedPreparation): string[] {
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
}

export function prepareWebSessionTabsSnapshotGroups(base: UnifiedPreparation) {
  const {
    state,
    snapshot,
    worktreeId,
    options,
    mirroredBrowserTabs,
    mergedBrowserUnifiedTabIds,
    displacedEditorTabIds,
    validUnifiedTabIds,
    currentUnifiedTabs
  } = base
  const storedGroups = state.groupsByWorktree[worktreeId] ?? []
  const currentGroups =
    displacedEditorTabIds.size === 0
      ? storedGroups
      : storedGroups.map((group) => rekeyTabGroup(group, displacedEditorTabIds))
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
  const clientOwnedPlacement = awaitsServerLayout
    ? null
    : placeTabsInClientGroups(base, {
        currentGroups,
        clientGroupIdByLocalTabId,
        mergedBrowserRekeyedTabIds,
        crossGroupFocusTabId,
        unplacedTabIds,
        keepsServerGroups,
        pairedFrameKeepsRows
      })
  const adoptedGroups =
    clientOwnedPlacement || awaitsServerLayout
      ? null
      : adoptHostGroups(base, currentGroups, clientGroupIdByLocalTabId)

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

  const nextTabBarOrder = orderTabBar(base)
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
