import type {
  RuntimeMobileSessionRetiredTerminalSurface,
  RuntimeMobileSessionTabGroup,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTerminalTab
} from '#shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { balanceChangedGroupRuns } from '#shared/workspace-layout/tab-groups/tab-group-balance'
import type { TabGroupLayoutNode } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import { appendRetiredTerminalSurfaceProofs } from '#shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import { retireLeavesFromTerminalLayout } from '#shared/workspace-layout/terminal-topology/terminal-layout-leaf-retirement'

export type RetiredTerminalSurface = {
  worktreeId: string
  parentTabId: string
  leafId: string
  ptyId: string
  incarnationId?: string
  retiredAt?: number
}

export function pruneTabGroupLayoutAfterRetirement(
  layout: TabGroupLayoutNode | undefined,
  retainedGroupIds: ReadonlySet<string>,
  equalize = false
): TabGroupLayoutNode | undefined {
  if (equalize) {
    return balanceChangedGroupRuns(
      layout,
      pruneTabGroupLayoutAfterRetirement(layout, retainedGroupIds)
    )
  }
  if (!layout) {
    return undefined
  }
  if (layout.type === 'leaf') {
    return retainedGroupIds.has(layout.groupId) ? layout : undefined
  }
  const first = pruneTabGroupLayoutAfterRetirement(layout.first, retainedGroupIds)
  const second = pruneTabGroupLayoutAfterRetirement(layout.second, retainedGroupIds)
  if (first && second) {
    return { ...layout, first, second }
  }
  return first ?? second
}

function chooseGroupActiveTab(
  group: RuntimeMobileSessionTabGroup,
  retainedTabIds: ReadonlySet<string>
): string | null {
  if (group.activeTabId && retainedTabIds.has(group.activeTabId)) {
    return group.activeTabId
  }
  const recent = group.recentTabIds?.findLast((tabId) => retainedTabIds.has(tabId))
  return recent ?? group.tabOrder.find((tabId) => retainedTabIds.has(tabId)) ?? null
}

export function repairMobileSessionTabGroupsAfterRetirement(
  groups: readonly RuntimeMobileSessionTabGroup[] | undefined,
  validTopLevelIds: ReadonlySet<string>
): RuntimeMobileSessionTabGroup[] | undefined {
  if (!groups) {
    return undefined
  }
  const repaired = groups.flatMap((group) => {
    const tabOrder = group.tabOrder.filter((tabId) => validTopLevelIds.has(tabId))
    if (tabOrder.length === 0) {
      return []
    }
    const retained = new Set(tabOrder)
    const recentTabIds = group.recentTabIds?.filter((tabId) => retained.has(tabId))
    return [
      {
        ...group,
        tabOrder,
        activeTabId: chooseGroupActiveTab(group, retained),
        ...(recentTabIds && recentTabIds.length > 0 ? { recentTabIds } : {})
      }
    ]
  })
  return repaired.length > 0 ? repaired : undefined
}

/** A tab group lists a terminal by its parent tab, every other tab by its own id. */
function topLevelTabId(tab: RuntimeMobileSessionSnapshotTab): string {
  return tab.type === 'terminal' ? tab.parentTabId : tab.id
}

function chooseActiveSurface(
  tabs: readonly RuntimeMobileSessionSnapshotTab[],
  previousActiveId: string | null,
  groups: readonly RuntimeMobileSessionTabGroup[] | undefined,
  previousActiveGroupId: string | null
): RuntimeMobileSessionSnapshotTab | null {
  const previous = previousActiveId ? tabs.find((tab) => tab.id === previousActiveId) : undefined
  if (previous) {
    return previous
  }
  const activeGroup =
    groups?.find((group) => group.id === previousActiveGroupId) ?? groups?.[0] ?? null
  const activeTopLevelId = activeGroup?.activeTabId
  return (
    (activeTopLevelId
      ? (tabs.find((tab) => topLevelTabId(tab) === activeTopLevelId && tab.isActive) ??
        tabs.find((tab) => topLevelTabId(tab) === activeTopLevelId))
      : undefined) ??
    tabs.find((tab) => tab.isActive) ??
    tabs[0] ??
    null
  )
}

function terminalMatchesRetirement(
  tab: RuntimeMobileSessionTerminalTab,
  ptyId: string,
  exactSurfaceKeys: ReadonlySet<string>,
  exactOnly: boolean
): boolean {
  const surfaceKey = `${tab.parentTabId}\0${tab.leafId}`
  if (exactSurfaceKeys.has(surfaceKey)) {
    const leafPtyId = tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]
    return (!tab.ptyId || tab.ptyId === ptyId) && (!leafPtyId || leafPtyId === ptyId)
  }
  if (exactOnly) {
    return false
  }
  return tab.ptyId === ptyId || tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId] === ptyId
}

export function retireTerminalSurfacesFromSnapshot(args: {
  snapshot: RuntimeMobileSessionTabsSnapshot
  ptyId: string
  exactSurfaces?: readonly Pick<RetiredTerminalSurface, 'parentTabId' | 'leafId'>[]
  equalize?: boolean
  exactOnly?: boolean
  retirementProofs?: readonly RuntimeMobileSessionRetiredTerminalSurface[]
}): { snapshot: RuntimeMobileSessionTabsSnapshot; retired: RetiredTerminalSurface[] } | null {
  const exactSurfaceKeys = new Set(
    (args.exactSurfaces ?? []).map((surface) => `${surface.parentTabId}\0${surface.leafId}`)
  )
  const retiredTabs = args.snapshot.tabs.filter(
    (tab): tab is RuntimeMobileSessionTerminalTab =>
      tab.type === 'terminal' &&
      terminalMatchesRetirement(tab, args.ptyId, exactSurfaceKeys, args.exactOnly === true)
  )
  if (retiredTabs.length === 0) {
    return null
  }

  const byParent = new Map<
    string,
    {
      leafIds: Set<string>
      fallback?: TerminalLayoutSnapshot
      wasActive: boolean
      remaining: Map<TerminalLayoutSnapshot, TerminalLayoutSnapshot | null>
    }
  >()
  for (const tab of retiredTabs) {
    let parent = byParent.get(tab.parentTabId)
    if (!parent) {
      parent = {
        leafIds: new Set(),
        fallback: tab.parentLayout,
        wasActive: false,
        remaining: new Map()
      }
      byParent.set(tab.parentTabId, parent)
    }
    parent.leafIds.add(tab.leafId)
    parent.wasActive ||= tab.isActive
  }
  const retiredIds = new Set(retiredTabs.map((tab) => tab.id))
  let tabs = args.snapshot.tabs.filter((tab) => !retiredIds.has(tab.id))
  tabs = tabs.map((tab) => {
    if (tab.type !== 'terminal') {
      return tab
    }
    const parent = byParent.get(tab.parentTabId)
    if (!parent) {
      return tab
    }
    // Sibling rows can share a layout. Keep distinct snapshots' per-pane records separate.
    const sourceLayout = tab.parentLayout ?? parent.fallback
    let parentLayout = sourceLayout && parent.remaining.get(sourceLayout)
    if (sourceLayout && parentLayout === undefined) {
      parentLayout = retireLeavesFromTerminalLayout(sourceLayout, parent.leafIds, args.equalize)
      parent.remaining.set(sourceLayout, parentLayout)
    }
    return {
      ...tab,
      ...(parentLayout ? { parentLayout } : {}),
      isActive: tab.isActive || parent.wasActive
    }
  })

  const validTopLevelIds = new Set(tabs.map(topLevelTabId))
  const tabGroups = repairMobileSessionTabGroupsAfterRetirement(
    args.snapshot.tabGroups,
    validTopLevelIds
  )
  const active = chooseActiveSurface(
    tabs,
    args.snapshot.activeTabId,
    tabGroups,
    args.snapshot.activeGroupId
  )
  tabs = tabs.map((tab) => ({ ...tab, isActive: tab.id === active?.id }))
  const activeTopLevelId = active ? topLevelTabId(active) : null
  const activeGroupId =
    (activeTopLevelId
      ? tabGroups?.find((group) => group.tabOrder.includes(activeTopLevelId))?.id
      : undefined) ??
    tabGroups?.[0]?.id ??
    null
  const retainedGroupIds = new Set(tabGroups?.map((group) => group.id) ?? [])

  const retired = retiredTabs.map((tab) => ({
    worktreeId: args.snapshot.worktree,
    parentTabId: tab.parentTabId,
    leafId: tab.leafId,
    ptyId: args.ptyId
  }))
  return {
    snapshot: {
      ...args.snapshot,
      snapshotVersion: args.snapshot.snapshotVersion + 1,
      activeGroupId,
      activeTabId: active?.id ?? null,
      activeTabType: active?.type ?? null,
      ...(tabGroups ? { tabGroups } : { tabGroups: undefined }),
      ...(args.snapshot.tabGroupLayout
        ? {
            tabGroupLayout: pruneTabGroupLayoutAfterRetirement(
              args.snapshot.tabGroupLayout,
              retainedGroupIds,
              args.equalize
            )
          }
        : {}),
      ...(args.retirementProofs && args.retirementProofs.length > 0
        ? {
            retiredTerminalSurfaces: appendRetiredTerminalSurfaceProofs(
              args.snapshot.retiredTerminalSurfaces,
              args.retirementProofs
            )
          }
        : {}),
      tabs
    },
    retired
  }
}
