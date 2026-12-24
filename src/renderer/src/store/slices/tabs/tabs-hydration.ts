import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { legacyEditorTabs } from './legacy-editor-tab-hydration'
import { structuredLaunchSlotIds } from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isValidTerminalTabId } from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { resolveTabGroupOwners } from '../../../../../shared/workspace-layout/tab-groups/tab-group-owners'
import {
  adoptGrouplessTabs,
  appendOwnedTabIdsToGroups,
  layoutSpanningGroups
} from './tab-group-reference-repair'
import {
  dedupeEditorTabsWithinGroups,
  getPersistedEditFileIdsByWorktree,
  selectHydratedActiveGroupId
} from './tab-hydration-records'
import { sanitizeRecentTabIds } from './tab-selection-history'
import { dedupeTabOrder } from '../../../../../shared/workspace-layout/tab-groups/tab-order'
import {
  normalizeTabFolders,
  renameTabFolderMembers
} from '../../../../../shared/workspace-layout/tab-groups/tab-folders'
import { restoresSavedContentTab } from '../../../../../shared/workspace-layout/editor-tabs/saved-editor-tab-restore'

export type RestoredTerminalTitleChange = { before: string; after: string }

type HydratedTabState = {
  unifiedTabsByWorktree: Record<string, Tab[]>
  groupsByWorktree: Record<string, TabGroup[]>
  activeGroupIdByWorktree: Record<string, string>
  layoutByWorktree: Record<string, TabGroupLayoutNode>
}

/** Keep one leaf per surviving group; repeats draw duplicate tab strips in separate columns. */
export function pruneTabGroupLayoutForGroups(
  root: TabGroupLayoutNode,
  validGroupIds: Set<string>
): TabGroupLayoutNode | null {
  return pruneLayoutNodeForGroups(root, validGroupIds, new Set())
}

function pruneLayoutNodeForGroups(
  root: TabGroupLayoutNode,
  validGroupIds: Set<string>,
  placedGroupIds: Set<string>
): TabGroupLayoutNode | null {
  if (root.type === 'leaf') {
    if (!validGroupIds.has(root.groupId) || placedGroupIds.has(root.groupId)) {
      return null
    }
    placedGroupIds.add(root.groupId)
    return root
  }

  const first = pruneLayoutNodeForGroups(root.first, validGroupIds, placedGroupIds)
  const second = pruneLayoutNodeForGroups(root.second, validGroupIds, placedGroupIds)

  if (first === null) {
    return second
  }
  if (second === null) {
    return first
  }
  if (first === root.first && second === root.second) {
    return root
  }

  return { ...root, first, second }
}

/**
 * Tabs come from the tab bar alone; terminal rows it lacks are adopted later by reconciliation.
 * A chat-only workspace (a project a WSL host now owns) keeps just its native chat tabs.
 */
export function buildHydratedTabState(
  session: WorkspaceSessionState,
  validWorktreeIds: Set<string>,
  /** A diff, conflict or check tab a frame build keeps: its frame carries the tab's view. */
  keepsTransientTab: (worktreeId: string, entityId: string) => boolean = () => false,
  chatOnlyWorktreeIds: ReadonlySet<string> = new Set(),
  /** A frame build draws main's empty split groups; a saved session never holds one. */
  keepsEmptyGroups = false,
  /** The earlier local terminal hydration may have stripped a transient agent title. */
  restoredTerminalTitleChanges?: (
    worktreeId: string
  ) => ReadonlyMap<string, RestoredTerminalTitleChange> | undefined
): HydratedTabState {
  const tabsByWorktree: Record<string, Tab[]> = {}
  const groupsByWorktree: Record<string, TabGroup[]> = {}
  const activeGroupIdByWorktree: Record<string, string> = {}
  const layoutByWorktree: Record<string, TabGroupLayoutNode> = {}
  const tabIdAliasesByWorktree: Record<string, Map<string, Map<string, string>>> = {}
  const persistedEditFileIdsByWorktree = getPersistedEditFileIdsByWorktree(session)

  for (const [worktreeId, tabs] of Object.entries(
    session.unifiedTabs ?? legacyEditorTabs(session)
  )) {
    const chatOnly = chatOnlyWorktreeIds.has(worktreeId)
    if (!validWorktreeIds.has(worktreeId) && !chatOnly) {
      continue
    }
    if (tabs.length === 0) {
      continue
    }
    const persistedEditFileIds = persistedEditFileIdsByWorktree[worktreeId] ?? new Set<string>()
    const generatedTitleByTerminalId = new Map(
      (session.tabsByWorktree[worktreeId] ?? [])
        .filter((tab) => tab.generatedTitle?.trim())
        .map((tab) => [tab.id, tab.generatedTitle!.trim()])
    )
    const quickCommandLabelByTerminalId = new Map(
      (session.tabsByWorktree[worktreeId] ?? [])
        .filter((tab) => tab.quickCommandLabel?.trim())
        .map((tab) => [tab.id, tab.quickCommandLabel!.trim()])
    )
    const aiVaultTitleByTerminalId = new Map(
      (session.tabsByWorktree[worktreeId] ?? [])
        .filter((tab) => tab.aiVaultTitle)
        .map((tab) => [tab.id, tab.aiVaultTitle!])
    )
    const titleChanges = restoredTerminalTitleChanges?.(worktreeId)
    const hydratedTabs = tabs
      .map((tab) => {
        const entityId = tab.entityId ?? tab.id
        if (tab.contentType !== 'terminal') {
          return { ...tab, entityId }
        }
        const quickCommandLabel = tab.quickCommandLabel?.trim()
          ? tab.quickCommandLabel.trim()
          : quickCommandLabelByTerminalId.get(entityId)
        const generatedLabel = generatedTitleByTerminalId.get(entityId)
        const aiVaultTitle = tab.aiVaultTitle ?? aiVaultTitleByTerminalId.get(entityId)
        const titleChange = titleChanges?.get(entityId)
        const label =
          titleChange &&
          tab.label === titleChange.before &&
          (!tab.executionHostId || tab.executionHostId === LOCAL_EXECUTION_HOST_ID)
            ? titleChange.after
            : tab.label
        return {
          ...tab,
          entityId,
          label,
          ...(quickCommandLabel ? { quickCommandLabel } : {}),
          ...(aiVaultTitle ? { aiVaultTitle } : {}),
          ...(!tab.generatedLabel?.trim() && generatedLabel ? { generatedLabel } : {})
        }
      })
      .filter((tab) => {
        if (chatOnly && tab.contentType !== 'agent-session') {
          return false
        }
        if (tab.contentType === 'terminal') {
          // Why: old web-client sessions could persist host surface ids
          // containing "::"; those are invalid pane-key tab ids.
          return isValidTerminalTabId(tab.id) && isValidTerminalTabId(tab.entityId)
        }
        // The same rule main's layout load applies, so neither holds a tab the other drops.
        return restoresSavedContentTab(tab, persistedEditFileIds, () =>
          keepsTransientTab(worktreeId, tab.entityId)
        )
      })
      .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
    // Why after the sort: the surviving record is the one the strip renders first.
    const deduped = dedupeEditorTabsWithinGroups(hydratedTabs)
    tabsByWorktree[worktreeId] = deduped.tabs
    tabIdAliasesByWorktree[worktreeId] = deduped.tabIdAliasesByGroup
  }

  for (const [worktreeId, groups] of Object.entries(session.tabGroups ?? {})) {
    if (!validWorktreeIds.has(worktreeId) && !chatOnlyWorktreeIds.has(worktreeId)) {
      continue
    }
    if (groups.length === 0) {
      continue
    }

    const hydratedTabsForWorktree = tabsByWorktree[worktreeId] ?? []
    const pinnedTabIds = new Set(
      hydratedTabsForWorktree.flatMap((tab) => (tab.isPinned ? [tab.id] : []))
    )
    const tabIdAliasesByGroup = tabIdAliasesByWorktree[worktreeId]
    const tabOwners = resolveTabGroupOwners(hydratedTabsForWorktree, groups, tabIdAliasesByGroup)
    const validatedGroups = appendOwnedTabIdsToGroups(groups, tabOwners).map((g) => {
      const slots = structuredLaunchSlotIds(worktreeId, g.id)
      const tabIdAliases = tabIdAliasesByGroup?.get(g.id)
      const canonicalTabId = (tabId: string): string => tabIdAliases?.get(tabId) ?? tabId
      // Repair persisted duplicate tabOrder IDs before neighbor/count-dependent operations.
      const tabOrder = dedupeTabOrder(
        g.tabOrder
          .map(canonicalTabId)
          .filter((tid) => tabOwners.get(tid) === g.id || slots.has(tid))
      )
      const canonicalActiveTabId = g.activeTabId ? canonicalTabId(g.activeTabId) : null
      const ownedTabOrder = tabOrder.filter((id) => tabOwners.get(id) === g.id)
      // Sanitize stale MRU IDs and put active tab last so first close restores prior selection rather than a neighbor.
      const sanitizedRecent = sanitizeRecentTabIds(
        g.recentTabIds?.map(canonicalTabId),
        ownedTabOrder
      )
      // Why: a saved active tab that did not restore hands the pane to the last used tab, as closing it does.
      const activeTabId =
        canonicalActiveTabId && tabOwners.get(canonicalActiveTabId) !== g.id
          ? (sanitizedRecent.at(-1) ?? ownedTabOrder[0] ?? null)
          : canonicalActiveTabId
      // On main-owned layouts, avoid mutating untouched groups' MRU order on hydration; tab activation records the leaving active tab lazily.
      const recentTabIds = sanitizedRecent
      const restored = {
        ...g,
        tabOrder,
        activeTabId,
        ...(g.recentTabIds === undefined ? {} : { recentTabIds })
      }
      // Members follow their tab to the id it was folded into, and tabs that did not restore leave.
      return g.folders
        ? normalizeTabFolders(
            { ...restored, folders: renameTabFolderMembers(g.folders, canonicalTabId) },
            (tabId) => pinnedTabIds.has(tabId)
          )
        : restored
    })
    const hydratedGroups = validatedGroups.filter((group, index) => {
      const hadTabsBeforeHydration = groups[index]?.tabOrder.length > 0
      if (group.tabOrder.length > 0) {
        return true
      }
      if (keepsEmptyGroups && !hadTabsBeforeHydration) {
        return true
      }
      if (hadTabsBeforeHydration) {
        return false
      }
      return validatedGroups.every((candidate) => candidate.tabOrder.length === 0)
    })
    if (hydratedGroups.length === 0) {
      if ((tabsByWorktree[worktreeId] ?? []).length === 0) {
        delete tabsByWorktree[worktreeId]
      }
      continue
    }

    groupsByWorktree[worktreeId] = hydratedGroups
    const activeGroupId = selectHydratedActiveGroupId(
      hydratedGroups,
      session.activeGroupIdByWorktree?.[worktreeId],
      keepsEmptyGroups
    )
    if (activeGroupId) {
      activeGroupIdByWorktree[worktreeId] = activeGroupId
    }
    const hydratedGroupIds = new Set(hydratedGroups.map((group) => group.id))
    const hydratedLayout = session.tabGroupLayouts?.[worktreeId]
      ? pruneTabGroupLayoutForGroups(session.tabGroupLayouts[worktreeId], hydratedGroupIds)
      : null
    // A partial layout must still render every surviving group.
    layoutByWorktree[worktreeId] = layoutSpanningGroups(hydratedGroups, hydratedLayout)
  }

  adoptGrouplessTabs(tabsByWorktree, groupsByWorktree, activeGroupIdByWorktree, layoutByWorktree)

  // A window sharing a workspace gets its splits with main's first frame; keep the saved one in front for it.
  for (const worktreeId of keepsEmptyGroups ? [] : validWorktreeIds) {
    const savedGroupId = session.activeGroupIdByWorktree?.[worktreeId]
    if (savedGroupId && !session.tabGroups?.[worktreeId]) {
      activeGroupIdByWorktree[worktreeId] ??= savedGroupId
    }
  }

  return {
    unifiedTabsByWorktree: tabsByWorktree,
    groupsByWorktree,
    activeGroupIdByWorktree,
    layoutByWorktree
  }
}
