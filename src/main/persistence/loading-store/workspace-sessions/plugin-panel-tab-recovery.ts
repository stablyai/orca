import { z } from 'zod'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { isPluginPanelTabKey } from '../../../../shared/plugins/frames/plugin-tab-key'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import {
  folderIdOfSelector,
  normalizeWorkspaceSessionKeyToWorkspaceId
} from '../../../../shared/workspace/identity/workspace-scope'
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
  executionHostOfPartition,
  normalizeWorkspaceSessionPartitionId,
  personWorkspacePartition,
  TEAMMATE_HOMES_SESSION_PARTITION
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { pruneGroupLayout } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import {
  tabGroupLayoutNodeSchema,
  tabSchema
} from '../../../../shared/workspace-session/workspace-session-tab-schemas'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { listAllWorktreeMetaEntries } from '../worktree-metadata/worktree-host-meta-projection'

type Sessions = Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'>
type Catalog = Pick<
  PersistedState,
  | 'worktreeMeta'
  | 'worktreeMetaByIdentity'
  | 'worktreeIdentityAliases'
  | 'folderWorkspaces'
  | 'projectGroups'
>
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
  { key, tabs, tree }: SavedPanels,
  exists: (worktreeId: string) => boolean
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
    session.activeWorkspaceKey !== key &&
    !exists(worktreeId)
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
  // Collapse deleted neighbors before finding anchors, then replay only the missing panel splits.
  const liveGroups = new Set(groups.map((group) => group.id))
  const survivingTree = pruneGroupLayout(tree, new Set([...liveGroups, ...panelGroups]))
  const held = heldEmptyGroupsOf({
    worktreeId,
    tabs: [],
    groupLayout: survivingTree,
    groups: [...collectTabGroupLayoutGroupIds(survivingTree)]
      .filter((id) => panelGroups.has(id) && !liveGroups.has(id))
      .map((id) => ({ id, tabOrder: [] }))
  })
  // A replacement layout shares no anchor with the saved panel subtree.
  const first = groups[0]
  const placements =
    first && held[0] && !held[0].split
      ? [
          {
            groupId: held[0].groupId,
            split: { besideGroupId: first.id, direction: 'right' as const }
          },
          ...held.slice(1)
        ]
      : held
  const { workspace, kept } = placeHeldEmptyGroups(
    {
      worktreeId,
      tabs: [],
      groups,
      groupLayout: session.tabGroupLayouts?.[key]
    },
    placements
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
  raw: unknown,
  catalog: Catalog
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
  // A legacy save can omit every session key for an inactive, panel-only workspace.
  let worktrees: Set<string> | undefined
  function exists(host: ExecutionHostId, worktreeId: string): boolean {
    const folder = folderIdOfSelector(physicalWorkspaceOf(worktreeId))
    if (folder) {
      return catalog.folderWorkspaces.some(
        (row) => row.id === folder && getFolderWorkspaceHostId(row, catalog.projectGroups) === host
      )
    }
    worktrees ??= new Set(
      listAllWorktreeMetaEntries({ state: catalog }).map((entry) =>
        composeWorktreeHostIdentity(entry.hostId, entry.worktreeId)
      )
    )
    return worktrees.has(composeWorktreeHostIdentity(host, worktreeId))
  }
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
    const known = (worktreeId: string) => exists(executionHostOfPartition(id), worktreeId)
    if (id === LOCAL_EXECUTION_HOST_ID) {
      restoredLocal = restoreWorkspace(restoredLocal, parsed.data, known)
    } else {
      const session = restoredHosts?.[id]
      if (session) {
        const recovered = restoreWorkspace(session, parsed.data, known)
        if (recovered !== session) {
          restoredHosts = { ...restoredHosts, [id]: recovered }
        }
      }
    }
  }
  return { local: restoredLocal, hosts: restoredHosts }
}
