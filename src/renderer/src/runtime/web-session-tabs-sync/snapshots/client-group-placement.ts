import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  isWebSessionBrowserPlacementGroupReserved,
  peekWebSessionBrowserPlacementGroup
} from '@/runtime/browser/placement/web-session-browser-placement'
import { peekWebSessionTerminalPlacementGroup } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { reconcileClientOwnedTabPlacement } from '../placement/web-session-client-owned-tab-placement'
import { collectHostPredecessors } from '../placement/layout-groups'
import { keepSplitLandingPlacement } from '../placement/split-landing-placement'

type UnifiedPreparation = ReturnType<typeof prepareWebSessionTabsSnapshotUnified>

function withRestoredPlaces(
  validTabIds: ReadonlySet<string>,
  groups: readonly TabGroup[],
  tabs: readonly Tab[]
): Set<string> {
  const recordedIds = new Set(tabs.map((tab) => tab.id))
  const placedIds = groups.flatMap((group) => group.tabOrder)
  return new Set([...validTabIds, ...placedIds.filter((id) => !recordedIds.has(id))])
}

/** Tabs that only got another id, old to new. They are renames: position and focus stay. */
function collectReplacedTabIds(
  { provisionalHandoffHostTabIds, mirroredEditorTabs, existingTabIndex }: UnifiedPreparation,
  mergedBrowserRekeyedTabIds: ReadonlyMap<string, string>
): Map<string, string> {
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
  return rekeyedTabIds
}

/** Where this client asked to put browser pages and terminals; repairs early adoption and lagging groups. */
function collectRequestedPlacements({
  environmentId,
  worktreeId,
  mirroredBrowserTabs,
  terminalSurfaceTabs
}: UnifiedPreparation): { tabId: string; groupId: string }[] {
  const placementMoves = mirroredBrowserTabs.flatMap((entry) => {
    const recordedGroupId = peekWebSessionBrowserPlacementGroup({
      environmentId,
      worktreeId,
      remotePageId: entry.remotePageId
    })
    if (!recordedGroupId) {
      return []
    }
    // The user may have moved the row since.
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
  return placementMoves
}

/**
 * Existing client groups own placement: append unseen tabs, drop vanished tabs and honor explicit focus.
 * Null on first adoption, which takes the host's order, active tabs and layout.
 */
export function placeTabsInClientGroups(
  base: UnifiedPreparation,
  {
    currentGroups,
    clientGroupIdByLocalTabId,
    mergedBrowserRekeyedTabIds,
    crossGroupFocusTabId,
    unplacedTabIds,
    keepsServerGroups,
    pairedFrameKeepsRows
  }: {
    currentGroups: TabGroup[]
    clientGroupIdByLocalTabId: ReadonlyMap<string, string>
    mergedBrowserRekeyedTabIds: ReadonlyMap<string, string>
    crossGroupFocusTabId: string | null
    unplacedTabIds: readonly string[]
    keepsServerGroups: boolean
    /** A paired desktop's frame that neither adds nor drops a tab. */
    pairedFrameKeepsRows: boolean
  }
) {
  const {
    state,
    snapshot,
    worktreeId,
    options,
    adoptsInitialHostGroups,
    mirroredUnifiedTabs,
    nextUnifiedTabs,
    validUnifiedTabIds,
    targetGroupId,
    hostToLocalTabId,
    honorSnapshotActiveFocus,
    intentUnifiedTabId,
    reservedEmptyPreviewFallbackTabId,
    currentUnifiedTabs
  } = base
  if (!nextUnifiedTabs && !keepsServerGroups && !pairedFrameKeepsRows) {
    return keepSplitLandingPlacement(state, worktreeId, currentGroups)
  }
  // preserveLocalLayout owns first adoption too; repair rendered leaves/groups or new tabs can land in invisible groups.
  if (!options?.preserveLocalLayout && (currentGroups.length === 0 || adoptsInitialHostGroups)) {
    return null
  }
  const rekeyedTabIds = collectReplacedTabIds(base, mergedBrowserRekeyedTabIds)
  const knownGroupTabIds = new Set(
    currentGroups.flatMap((group) =>
      group.tabOrder.map((tabId) => rekeyedTabIds.get(tabId) ?? tabId)
    )
  )
  const placementMoves = collectRequestedPlacements(base)
  const hostPredecessor = collectHostPredecessors(
    snapshot,
    hostToLocalTabId,
    knownGroupTabIds,
    options?.contentScope === 'agent-session'
  )
  const adoptedTabs = mirroredUnifiedTabs
    .filter((tab) => !knownGroupTabIds.has(tab.id))
    .map((tab) => {
      const afterTabId = hostPredecessor.get(tab.id)
      return {
        tabId: tab.id,
        groupId: clientGroupIdByLocalTabId.get(tab.id) ?? tab.groupId,
        ...(afterTabId ? { afterTabId } : {})
      }
    })
  adoptedTabs.push(...unplacedTabIds.map((tabId) => ({ tabId, groupId: targetGroupId })))
  if (pairedFrameKeepsRows && adoptedTabs.length === 0 && placementMoves.length === 0) {
    return {
      groups: currentGroups,
      activeGroupId: state.activeGroupIdByWorktree[worktreeId] ?? null,
      layout: state.layoutByWorktree[worktreeId] ?? null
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
    currentActiveGroupId: state.activeGroupIdByWorktree[worktreeId] ?? null,
    currentLayout: state.layoutByWorktree[worktreeId] ?? null,
    isGroupReserved: (groupId) =>
      keepsServerGroups || isWebSessionBrowserPlacementGroupReserved({ worktreeId, groupId })
  })
}
