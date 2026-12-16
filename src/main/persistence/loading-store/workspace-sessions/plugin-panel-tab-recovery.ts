import { z } from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { isPluginPanelTabKey } from '../../../../shared/plugins/frames/plugin-tab-key'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import {
  heldEmptyGroupsOf,
  placeHeldEmptyGroups
} from '../../../../shared/workspace-layout/tab-groups/held-empty-groups'
import { collectTabGroupLayoutGroupIds } from '../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import type {
  Tab,
  TabGroupLayoutNode
} from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  normalizeWorkspaceSessionPartitionId,
  personWorkspacePartition,
  TEAMMATE_HOMES_SESSION_PARTITION
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  tabGroupLayoutNodeSchema,
  tabSchema
} from '../../../../shared/workspace-session/workspace-session-tab-schemas'

type Sessions = Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>
type SavedPanels = { host: string; key: string; tabs: Tab[]; tree?: TabGroupLayoutNode }

/** Older builds preserve unknown profile domains, but strip unknown fields inside sessions. */
export function panelTabsForOlderBuilds(state: Sessions): SavedPanels[] | undefined {
  const rows: SavedPanels[] = []
  function collect(host: string, session: WorkspaceSessionState): void {
    for (const [key, entries] of Object.entries(session.unifiedTabs ?? {})) {
      if (entries.some((tab) => tab.contentType === 'plugin-panel')) {
        rows.push({
          host,
          key,
          tabs: entries.filter((tab) => tab.contentType === 'plugin-panel'),
          tree: session.tabGroupLayouts?.[key]
        })
      }
    }
  }
  collect(LOCAL_EXECUTION_HOST_ID, state.workspaceSession)
  for (const [host, session] of Object.entries(state.workspaceSessionsByHostId ?? {})) {
    if (session && host !== LOCAL_EXECUTION_HOST_ID) {
      collect(host, session)
    }
  }
  return rows.length ? rows : undefined
}

function restoreWorkspace(
  session: WorkspaceSessionState,
  { key, tabs, tree }: SavedPanels
): WorkspaceSessionState {
  const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(key)
  const current = session.unifiedTabs?.[key]
  if (current !== undefined && !Array.isArray(current)) {
    return session
  }
  if (
    !current &&
    !session.tabGroups?.[key] &&
    session.activeWorktreeId !== worktreeId &&
    session.activeWorkspaceKey !== key
  ) {
    return session
  }
  if (current?.some((tab) => tab.contentType === 'plugin-panel')) {
    return session
  }
  const ids = new Set(
    Object.values(session.unifiedTabs ?? {}).flatMap((entries) => entries.map((tab) => tab.id))
  )
  const restored = tabs.filter((tab) => {
    if (
      tab.worktreeId !== worktreeId ||
      tab.contentType !== 'plugin-panel' ||
      !isPluginPanelTabKey(tab.entityId) ||
      !tab.id ||
      !tab.groupId ||
      ids.has(tab.id)
    ) {
      return false
    }
    ids.add(tab.id)
    return true
  })
  if (!restored.length) {
    return session
  }
  const groups = (session.tabGroups?.[key] ?? []).map((group) => ({
    ...group,
    tabOrder: [...group.tabOrder]
  }))
  const panelGroups = new Set(restored.map((tab) => tab.groupId))
  // Restore panel-only splits against their old neighbors without rolling back newer split edits.
  const held = heldEmptyGroupsOf({
    worktreeId,
    tabs: [],
    groupLayout: tree,
    groups: [...collectTabGroupLayoutGroupIds(tree)]
      .filter((id) => panelGroups.has(id) && !groups.some((group) => group.id === id))
      .map((id) => ({ id, tabOrder: [] }))
  })
  const { workspace, kept } = placeHeldEmptyGroups(
    {
      worktreeId,
      tabs: [],
      groups,
      groupLayout: session.tabGroupLayouts?.[key]
    },
    held
  )
  for (const { groupId } of kept) {
    groups.push({ id: groupId, worktreeId, tabOrder: [], activeTabId: null })
  }
  for (const tab of restored.sort((a, b) => a.sortOrder - b.sortOrder)) {
    let group = groups.find((entry) => entry.id === tab.groupId) ?? groups[0]
    if (!group) {
      group = { id: tab.groupId, worktreeId, activeTabId: null, tabOrder: [] }
      groups.push(group)
    }
    tab.groupId = group.id
    if (!group.tabOrder.includes(tab.id)) {
      group.tabOrder.splice(Math.max(0, tab.sortOrder), 0, tab.id)
    }
  }
  return {
    ...session,
    ...(workspace.groupLayout && kept.length
      ? { tabGroupLayouts: { ...session.tabGroupLayouts, [key]: workspace.groupLayout } }
      : {}),
    unifiedTabs: { ...session.unifiedTabs, [key]: [...(current ?? []), ...restored] },
    tabGroups: { ...session.tabGroups, [key]: groups }
  }
}

/** Only repair a normalized session whose older writer dropped its panel rows. */
export function restorePanelTabs(
  local: WorkspaceSessionState,
  hosts: Sessions['workspaceSessionsByHostId'],
  raw: unknown
): { local: WorkspaceSessionState; hosts: Sessions['workspaceSessionsByHostId'] } {
  if (!Array.isArray(raw)) {
    return { local, hosts }
  }
  const schema = z.object({
    host: z.string(),
    key: z.string().min(1),
    tabs: z.array(tabSchema),
    tree: tabGroupLayoutNodeSchema.optional()
  })
  let restoredLocal = local
  let restoredHosts = hosts
  for (const row of raw) {
    const parsed = schema.safeParse(row)
    if (!parsed.success) {
      continue
    }
    const { host, key } = parsed.data
    const id = normalizeWorkspaceSessionPartitionId(host)
    if (
      !id ||
      id !== host ||
      (id === TEAMMATE_HOMES_SESSION_PARTITION) !== !!personWorkspacePartition(key)
    ) {
      continue
    }
    if (id === LOCAL_EXECUTION_HOST_ID) {
      restoredLocal = restoreWorkspace(restoredLocal, parsed.data)
    } else {
      const session = restoredHosts?.[id]
      if (session) {
        const recovered = restoreWorkspace(session, parsed.data)
        if (recovered !== session) {
          restoredHosts = { ...restoredHosts, [id]: recovered }
        }
      }
    }
  }
  return { local: restoredLocal, hosts: restoredHosts }
}
