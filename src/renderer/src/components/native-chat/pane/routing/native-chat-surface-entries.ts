import {
  resolveTileEntries,
  mergeTileHandoffEntries,
  sameNativeChatTileTargets,
  type NativeChatTileTarget
} from './native-chat-tile-targets'
import type { Tab, TabGroup } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { useAppStore } from '@/store'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  sameStructuredAgentSessionOwnerInputs,
  snapshotStructuredAgentSessionOwnerInputs,
  structuredAgentSessionOwnerForTab
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { isStructuredTab } from '../../../../../../shared/agent-session/view/structured-agent-session-tab'
import type {
  ShownNativeChatSurfaceEntry,
  StructuredAgentSessionTab
} from './native-chat-surface-slots'

const EMPTY_UNIFIED_TABS: readonly Tab[] = []
const EMPTY_GROUPS: readonly TabGroup[] = []

const EMPTY_TILE_TARGETS: readonly NativeChatTileTarget[] = []

function isStructuredAgentSessionTab(tab: Tab): tab is StructuredAgentSessionTab {
  return isStructuredTab(tab) && Boolean(tab.agentSessionAgent)
}

function resolveShownEntries(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  unifiedTabs: readonly Tab[],
  groups: readonly TabGroup[],
  activeGroupId: string | undefined,
  options: { isActive: boolean; preparingHandoff: boolean; handoffId: string | null },
  hintIndexes?: ReadonlyMap<string, number>
): {
  entries: ShownNativeChatSurfaceEntry[]
  needsOwnerInputs: boolean
  tabIndexes: Map<string, number>
} {
  const tabIndexes = new Map<string, number>()
  if (unifiedTabs.length === 0 || groups.length === 0) {
    return { entries: [], needsOwnerInputs: false, tabIndexes }
  }
  const wantedTabIds = new Set<string>()
  for (const group of groups) {
    if (group.activeTabId) {
      wantedTabIds.add(group.activeTabId)
    }
  }
  if (wantedTabIds.size === 0) {
    return { entries: [], needsOwnerInputs: false, tabIndexes }
  }
  const tabById = new Map<string, StructuredAgentSessionTab>()
  if (hintIndexes && hintIndexes.size > 0) {
    for (const tabId of wantedTabIds) {
      const hint = hintIndexes.get(tabId)
      if (hint === undefined || hint >= unifiedTabs.length) {
        continue
      }
      const candidate = unifiedTabs[hint]
      if (candidate?.id !== tabId) {
        continue
      }
      tabIndexes.set(tabId, hint)
      if (isStructuredAgentSessionTab(candidate)) {
        tabById.set(tabId, candidate)
      }
      wantedTabIds.delete(tabId)
    }
  }
  if (wantedTabIds.size > 0) {
    for (let index = 0; index < unifiedTabs.length; index += 1) {
      const tab = unifiedTabs[index]!
      if (!wantedTabIds.has(tab.id)) {
        continue
      }
      tabIndexes.set(tab.id, index)
      if (isStructuredAgentSessionTab(tab)) {
        tabById.set(tab.id, tab)
      }
      wantedTabIds.delete(tab.id)
      if (wantedTabIds.size === 0) {
        break
      }
    }
  }
  if (tabById.size === 0) {
    return { entries: [], needsOwnerInputs: false, tabIndexes }
  }
  const entries: ShownNativeChatSurfaceEntry[] = []
  const hasSplitGroups = groups.length > 1
  let needsOwnerInputs = false
  for (const group of groups) {
    if (!group.activeTabId) {
      continue
    }
    const tab = tabById.get(group.activeTabId)
    if (!tab) {
      continue
    }
    if (!tab.executionHostId) {
      needsOwnerInputs = true
    }
    const owner = structuredAgentSessionOwnerForTab(state, tab)
    if (!owner) {
      continue
    }
    entries.push({
      worktreeId,
      tab,
      groupId: group.id,
      owner,
      isActive: options.isActive,
      isFocusedGroup: options.isActive && group.id === activeGroupId,
      preparingHandoff: options.preparingHandoff,
      hasSplitGroups,
      handoffId: options.handoffId
    })
  }
  return { entries, needsOwnerInputs, tabIndexes }
}

function sameEntry(a: ShownNativeChatSurfaceEntry, b: ShownNativeChatSurfaceEntry): boolean {
  return (
    a.worktreeId === b.worktreeId &&
    a.tab === b.tab &&
    a.groupId === b.groupId &&
    a.tilePaneId === b.tilePaneId &&
    a.owner === b.owner &&
    a.isActive === b.isActive &&
    a.isFocusedGroup === b.isFocusedGroup &&
    a.preparingHandoff === b.preparingHandoff &&
    a.hasSplitGroups === b.hasSplitGroups &&
    a.handoffId === b.handoffId
  )
}

export function sameEntries(
  a: readonly ShownNativeChatSurfaceEntry[],
  b: readonly ShownNativeChatSurfaceEntry[]
): boolean {
  return a.length === b.length && a.every((entry, index) => sameEntry(entry, b[index]!))
}

const EMPTY_ENTRIES: readonly ShownNativeChatSurfaceEntry[] = []

/**
 * Memoized store selector for visible structured chat surfaces.
 * Short-circuits on keyed slice references with zero tab traversal on unrelated store writes,
 * and checks all legacy workspace-owner inputs whenever any shown tab lacks an executionHostId.
 */
export function createNativeChatSurfaceEntriesSelector(): (
  state: ReturnType<typeof useAppStore.getState>,
  activeWorktreeId: string | null,
  isTerminalViewActive: boolean,
  tileTargets?: readonly NativeChatTileTarget[],
  focusedPaneId?: string | null
) => readonly ShownNativeChatSurfaceEntry[] {
  let cached: {
    activeWorktreeId: string | null
    activeTabs: readonly Tab[]
    activeGroups: readonly TabGroup[]
    activeGroupId: string | undefined
    activeTabIndexes: Map<string, number>
    pendingId: string | null
    handoffWorktreeId: string | null
    handoffTabs: readonly Tab[]
    handoffGroups: readonly TabGroup[]
    handoffActiveGroupId: string | undefined
    handoffTabIndexes: Map<string, number>
    needsOwnerInputs: boolean
    ownerInputs: WorktreeRuntimeOwnerState | null
    entries: readonly ShownNativeChatSurfaceEntry[]
    tileTargets: readonly NativeChatTileTarget[]
    tileTabs: readonly (readonly Tab[])[]
    focusedPaneId: string | null
    tileMode: boolean
  } | null = null

  return (
    state,
    activeWorktreeId,
    isTerminalViewActive,
    requestedTileTargets,
    focusedPaneId = null
  ) => {
    if (!isTerminalViewActive) {
      cached = null
      return EMPTY_ENTRIES
    }
    const tileMode = requestedTileTargets !== undefined
    const tileTargets = requestedTileTargets ?? EMPTY_TILE_TARGETS
    const activeTabs = activeWorktreeId
      ? (state.unifiedTabsByWorktree[activeWorktreeId] ?? EMPTY_UNIFIED_TABS)
      : EMPTY_UNIFIED_TABS
    const activeGroups = activeWorktreeId
      ? (state.groupsByWorktree[activeWorktreeId] ?? EMPTY_GROUPS)
      : EMPTY_GROUPS
    const activeGroupId = activeWorktreeId
      ? state.activeGroupIdByWorktree[activeWorktreeId]
      : undefined
    const pendingId = state.activePendingCreationId ?? null
    const pending = pendingId ? state.pendingWorktreeCreations[pendingId] : undefined
    const handoffWorktreeId =
      pending?.chatInputHandedOff && pending.worktreeId ? pending.worktreeId : null
    const hasDistinctHandoff = Boolean(handoffWorktreeId && handoffWorktreeId !== activeWorktreeId)
    const needsHandoffEntries = Boolean(handoffWorktreeId && (tileMode || hasDistinctHandoff))
    const handoffTabs = needsHandoffEntries
      ? (state.unifiedTabsByWorktree[handoffWorktreeId!] ?? EMPTY_UNIFIED_TABS)
      : EMPTY_UNIFIED_TABS
    const handoffGroups = needsHandoffEntries
      ? (state.groupsByWorktree[handoffWorktreeId!] ?? EMPTY_GROUPS)
      : EMPTY_GROUPS
    const handoffActiveGroupId = needsHandoffEntries
      ? state.activeGroupIdByWorktree[handoffWorktreeId!]
      : undefined

    const tileTabs = tileTargets.map(
      (target) => state.unifiedTabsByWorktree[target.worktreeId] ?? EMPTY_UNIFIED_TABS
    )
    const sameTiles =
      cached &&
      cached.tileMode === tileMode &&
      cached.focusedPaneId === focusedPaneId &&
      sameNativeChatTileTargets(tileTargets, cached.tileTargets, tileTabs, cached.tileTabs)
    if (
      cached &&
      sameTiles &&
      cached.activeWorktreeId === activeWorktreeId &&
      cached.activeTabs === activeTabs &&
      cached.activeGroups === activeGroups &&
      cached.activeGroupId === activeGroupId &&
      cached.pendingId === pendingId &&
      cached.handoffWorktreeId === handoffWorktreeId &&
      cached.handoffTabs === handoffTabs &&
      cached.handoffGroups === handoffGroups &&
      cached.handoffActiveGroupId === handoffActiveGroupId &&
      (!cached.needsOwnerInputs ||
        (cached.ownerInputs !== null &&
          sameStructuredAgentSessionOwnerInputs(cached.ownerInputs, state)))
    ) {
      return cached.entries
    }

    const nextEntries: ShownNativeChatSurfaceEntry[] = []
    let needsOwnerInputs = false
    let activeTabIndexes = new Map<string, number>()
    let handoffTabIndexes = new Map<string, number>()
    if (activeWorktreeId && !tileMode) {
      const isHandoffActive = handoffWorktreeId === activeWorktreeId
      const resolved = resolveShownEntries(
        state,
        activeWorktreeId,
        activeTabs,
        activeGroups,
        activeGroupId,
        {
          isActive: true,
          preparingHandoff: isHandoffActive,
          handoffId: isHandoffActive ? pendingId : null
        },
        cached?.activeWorktreeId === activeWorktreeId ? cached.activeTabIndexes : undefined
      )
      nextEntries.push(...resolved.entries)
      needsOwnerInputs ||= resolved.needsOwnerInputs
      activeTabIndexes = resolved.tabIndexes
    }
    const tiled = resolveTileEntries(state, tileTargets, tileTabs, focusedPaneId)
    nextEntries.push(...tiled.entries)
    needsOwnerInputs ||= tiled.needsOwnerInputs
    if (needsHandoffEntries && handoffWorktreeId) {
      const resolved = resolveShownEntries(
        state,
        handoffWorktreeId,
        handoffTabs,
        handoffGroups,
        handoffActiveGroupId,
        {
          isActive: false,
          preparingHandoff: true,
          handoffId: pendingId
        },
        cached?.handoffWorktreeId === handoffWorktreeId ? cached.handoffTabIndexes : undefined
      )
      mergeTileHandoffEntries(nextEntries, resolved.entries)
      needsOwnerInputs ||= resolved.needsOwnerInputs
      handoffTabIndexes = resolved.tabIndexes
    }

    const entries =
      cached && sameEntries(cached.entries, nextEntries) ? cached.entries : nextEntries
    cached = {
      activeWorktreeId,
      activeTabs,
      activeGroups,
      activeGroupId,
      activeTabIndexes,
      pendingId,
      handoffWorktreeId,
      handoffTabs,
      handoffGroups,
      handoffActiveGroupId,
      handoffTabIndexes,
      needsOwnerInputs,
      ownerInputs: needsOwnerInputs ? snapshotStructuredAgentSessionOwnerInputs(state) : null,
      entries,
      tileTargets: tileTargets.map((target) => ({ ...target })),
      tileTabs,
      focusedPaneId,
      tileMode
    }
    return entries
  }
}
