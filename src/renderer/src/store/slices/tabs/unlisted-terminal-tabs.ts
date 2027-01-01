import type { AppState } from '../../types'
import type { Tab, TabGroup } from '#shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import { dedupeTabOrder } from '#shared/workspace-layout/tab-groups/tab-order'
import { terminalTabHasReconnectablePty } from '../../terminals/retirement/terminal-orphan-cleanup'
import { ensureWorktreeGroup, updateGroup } from './tab-group-state'

type RelistedTerminalTabs = {
  tabs: Tab[]
  groups: TabGroup[]
  /** The group the terminals joined; undefined when none was missing. */
  joinedGroupId?: string
}

/** Live terminals that the workspace's tab list is missing. */
export function findUnlistedLiveTerminals(
  state: AppState,
  worktreeId: string,
  tabs: readonly Tab[]
): TerminalTab[] {
  const listedTerminalIds = new Set(
    tabs.filter((tab) => tab.contentType === 'terminal').map((tab) => tab.entityId)
  )
  return (state.tabsByWorktree[worktreeId] ?? []).filter(
    (tab) =>
      !listedTerminalIds.has(tab.id) &&
      // Reconnect or unverified host-loss evidence keeps legacy tabs live until replacement binds or user closes them.
      (terminalTabHasReconnectablePty(state, tab.id, tab.ptyId) ||
        state.unverifiedPtyLossTabIds[tab.id] === true)
  )
}

/** Adds the unlisted terminals at the end of the workspace's active or first group. */
export function relistTerminalTabs(
  state: AppState,
  worktreeId: string,
  tabs: Tab[],
  unlisted: TerminalTab[],
  storedGroups: TabGroup[] | undefined,
  activeGroupId: string | undefined
): RelistedTerminalTabs {
  const groups = storedGroups ?? []
  if (unlisted.length === 0) {
    return { tabs, groups }
  }
  const { group, created } = ensureWorktreeGroup(storedGroups, worktreeId, activeGroupId)
  unlisted.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt)
  const relisted = unlisted.map((tab): Tab => ({
    id: tab.id,
    entityId: tab.id,
    groupId: group.id,
    worktreeId,
    contentType: 'terminal',
    label: tab.title,
    ...(tab.quickCommandLabel?.trim() ? { quickCommandLabel: tab.quickCommandLabel.trim() } : {}),
    ...(tab.generatedTitle?.trim() ? { generatedLabel: tab.generatedTitle.trim() } : {}),
    ...(tab.aiVaultTitle ? { aiVaultTitle: tab.aiVaultTitle } : {}),
    customLabel: tab.customTitle,
    color: tab.color,
    sortOrder: tab.sortOrder,
    createdAt: tab.createdAt
  }))
  const relistedIds = relisted.map((tab) => tab.id)
  const rememberedTabId = state.activeTabIdByWorktree[worktreeId]
  const fallbackTabId =
    rememberedTabId && relistedIds.includes(rememberedTabId) ? rememberedTabId : relistedIds[0]
  return {
    tabs: [...tabs, ...relisted],
    groups: updateGroup(created ? [group] : groups, {
      ...group,
      // Why: restore runtime tabs into the active/root group so reattach cannot spawn a duplicate.
      activeTabId: group.activeTabId ?? fallbackTabId,
      tabOrder: dedupeTabOrder([...group.tabOrder, ...relistedIds])
    }),
    joinedGroupId: group.id
  }
}
