import type { AppState } from '../../types'
import { TAB_CONTENT_TRAITS, type Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { dropStaleTabsFromGroups } from './stale-tab-group-cleanup'
import { findUnlistedLiveTerminals, relistTerminalTabs } from './unlisted-terminal-tabs'
import { pruneTabGroupLayoutForGroups } from './tabs-hydration'
import {
  buildOrphanTerminalCleanupPatch,
  getOrphanTerminalIds
} from '../../terminals/retirement/terminal-orphan-cleanup'
import {
  createReconciliationDrafts,
  finishReconciliationDrafts,
  type ReconciliationDraftField
} from './tabs-reconciliation-batch'

export type WorktreeTabModelReconciliation = {
  patch: Partial<AppState>
  renderableTabCount: number
  activeRenderableTabId: string | null
}

export function hasRecordIndependentRenderableTab(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  worktreeId: string
): boolean {
  return (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
    (tab) => TAB_CONTENT_TRAITS[tab.contentType].renderableWithoutRecord
  )
}

/** Pure single-workspace reconciliation patch. */
export function projectWorktreeTabModelReconciliation(
  state: AppState,
  worktreeId: string
): WorktreeTabModelReconciliation {
  const drafts = createReconciliationDrafts(state)
  const unifiedTabs = drafts.unifiedTabs.get(worktreeId) ?? []
  const storedGroups = drafts.groups.get(worktreeId)
  const groups = storedGroups ?? []
  const storedActiveGroupId = drafts.activeGroups.get(worktreeId)
  const storedLayout = drafts.layout.get(worktreeId)
  const runtimeTerminalTabs = state.tabsByWorktree[worktreeId] ?? []
  const unlistedTerminals = findUnlistedLiveTerminals(state, worktreeId, unifiedTabs)
  const orphanTerminalIds = getOrphanTerminalIds(
    {
      tabsByWorktree: state.tabsByWorktree,
      unifiedTabsByWorktree: { [worktreeId]: unifiedTabs },
      ptyIdsByTabId: state.ptyIdsByTabId,
      lastKnownRelayPtyIdByTabId: state.lastKnownRelayPtyIdByTabId,
      deferredSshSessionIdsByTabId: state.deferredSshSessionIdsByTabId,
      pendingReconnectPtyIdByTabId: state.pendingReconnectPtyIdByTabId,
      unverifiedPtyLossTabIds: state.unverifiedPtyLossTabIds
    },
    worktreeId
  )
  const relisted = relistTerminalTabs(
    state,
    worktreeId,
    unifiedTabs,
    unlistedTerminals,
    storedGroups,
    storedActiveGroupId
  )
  const liveTerminalIds = new Set(
    runtimeTerminalTabs.filter((tab) => !orphanTerminalIds.has(tab.id)).map((tab) => tab.id)
  )
  let liveEditorIds: ReadonlySet<string> | undefined
  const liveBrowserIds = new Set(
    (state.browserTabsByWorktree[worktreeId] ?? []).map((browserTab) => browserTab.id)
  )

  const isRenderableTab = (tab: Tab): boolean => {
    if (tab.contentType === 'terminal') {
      return liveTerminalIds.has(tab.entityId)
    }
    if (tab.contentType === 'browser') {
      return liveBrowserIds.has(tab.entityId)
    }
    return (
      TAB_CONTENT_TRAITS[tab.contentType].renderableWithoutRecord ||
      (liveEditorIds ??= new Set(state.openFiles.map((file) => file.id))).has(tab.entityId)
    )
  }

  const renderableTabs = relisted.tabs.filter(isRenderableTab)
  // No filtering must preserve tab-array identity even if orphan/layout state changed.
  const validTabs = renderableTabs.length === relisted.tabs.length ? relisted.tabs : renderableTabs
  const validTabIds = new Set(validTabs.map((tab) => tab.id))
  const prunedGroups = dropStaleTabsFromGroups(relisted.groups, worktreeId, validTabIds)
  const groupsChanged =
    prunedGroups.length !== groups.length ||
    prunedGroups.some((group, index) => group !== groups[index])
  const nextGroups = groupsChanged ? prunedGroups : groups
  const activeGroupStillExists = nextGroups.some((group) => group.id === storedActiveGroupId)
  const nextActiveGroupId = activeGroupStillExists
    ? storedActiveGroupId
    : (nextGroups.find((group) => group.activeTabId !== null)?.id ??
      nextGroups[0]?.id ??
      storedActiveGroupId)
  const tabsChanged = validTabs !== unifiedTabs
  const activeGroupChanged = nextActiveGroupId !== storedActiveGroupId
  const baseNextLayout =
    storedLayout ??
    (relisted.joinedGroupId ? { type: 'leaf', groupId: relisted.joinedGroupId } : undefined)
  const validGroupIds = new Set(nextGroups.map((group) => group.id))
  const prunedNextLayout =
    baseNextLayout && validGroupIds.size > 0
      ? pruneTabGroupLayoutForGroups(baseNextLayout, validGroupIds)
      : baseNextLayout
  const nextLayout =
    prunedNextLayout ?? (nextGroups[0] ? { type: 'leaf', groupId: nextGroups[0].id } : undefined)
  const layoutChanged = nextLayout !== storedLayout
  let patch: Partial<AppState> = {}

  if (
    tabsChanged ||
    groupsChanged ||
    activeGroupChanged ||
    layoutChanged ||
    orphanTerminalIds.size > 0
  ) {
    const droppedTerminalEntityIds = unifiedTabs.flatMap((tab) =>
      tab.contentType === 'terminal' && !validTabIds.has(tab.id) ? [tab.entityId] : []
    )
    let nextUnreadTerminalTabs = state.unreadTerminalTabs
    if (droppedTerminalEntityIds.length > 0) {
      const copy = { ...state.unreadTerminalTabs }
      let changed = false
      for (const entityId of droppedTerminalEntityIds) {
        if (copy[entityId]) {
          delete copy[entityId]
          changed = true
        }
      }
      if (changed) {
        nextUnreadTerminalTabs = copy
      }
    }
    const written = new Set<ReconciliationDraftField>(['unifiedTabs', 'groups', 'activeGroups'])
    drafts.unifiedTabs.set(worktreeId, validTabs)
    drafts.groups.set(worktreeId, nextGroups)
    drafts.activeGroups.set(worktreeId, nextActiveGroupId)
    if (nextLayout && layoutChanged) {
      // Why: restored runtime terminals need a concrete leaf before activation.
      drafts.layout.set(worktreeId, nextLayout)
      written.add('layout')
    }
    patch = {
      ...finishReconciliationDrafts(drafts, written),
      ...(nextUnreadTerminalTabs !== state.unreadTerminalTabs
        ? { unreadTerminalTabs: nextUnreadTerminalTabs }
        : {}),
      ...(orphanTerminalIds.size > 0
        ? buildOrphanTerminalCleanupPatch(state, worktreeId, orphanTerminalIds)
        : {})
    }
  }

  // A paired desktop's page waits in no group until the workspace's server answers (#77165).
  const pairedDesktopTabIds = new Set(
    state.browserTabsByWorktree[worktreeId]?.flatMap((tab) =>
      tab.isPairedDesktopPage ? [tab.id] : []
    )
  )
  const isDrawn = (tab: Tab): boolean =>
    !pairedDesktopTabIds.has(tab.entityId) ||
    nextGroups.some((group) => group.tabOrder.includes(tab.id))

  return {
    patch,
    renderableTabCount: validTabs.filter(isDrawn).length,
    activeRenderableTabId:
      nextGroups.find((group) => group.id === nextActiveGroupId)?.activeTabId ??
      nextGroups.find((group) => group.activeTabId !== null)?.activeTabId ??
      null
  }
}
