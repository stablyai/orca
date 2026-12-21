import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { TabGroupLayoutNode } from '../../../shared/workspace-layout/tab-groups/tab-types'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'

// Worktree-keyed lists whose rows carry their own id; merged rows keep the destination's first.
const LIST_FIELDS = [
  'tabsByWorktree',
  'openFilesByWorktree',
  'browserTabsByWorktree',
  'clientHostedBrowserPagesByWorktree',
  'unifiedTabs',
  'tabGroups'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

// Worktree-keyed single values; the destination's stands only while it names a merged row.
const VALUE_FIELDS = [
  'activeFileIdByWorktree',
  'activeBrowserTabIdByWorktree',
  'activeTabTypeByWorktree',
  'activeTabIdByWorktree',
  'tabGroupLayouts',
  'activeGroupIdByWorktree',
  'defaultTerminalTabsAppliedByWorktreeId'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

type Keyed = Record<string, unknown> | undefined

function rowId(row: unknown): unknown {
  if (typeof row !== 'object' || !row) {
    return undefined
  }
  return 'id' in row ? row.id : 'filePath' in row ? row.filePath : undefined
}

function idsOf(list: unknown): Set<unknown> {
  return new Set(Array.isArray(list) ? list.map(rowId) : [])
}

/** Keep destination rows first. With a migrated session, source IDs already use destination paths. */
export function foldWorktreeSessionDestination(
  session: WorkspaceSessionState,
  oldWorktreeId: string,
  newWorktreeId: string,
  migrated?: WorkspaceSessionState
): WorkspaceSessionState | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the worktree-keyed record fields listed above are read, each a Record<string, unknown> or undefined.
  const view = session as unknown as Readonly<Record<string, Keyed>>
  const touched = [...LIST_FIELDS, ...VALUE_FIELDS].filter(
    (field) => view[field] && newWorktreeId in (view[field] ?? {})
  )
  if (touched.length === 0) {
    return null
  }
  const next: Record<string, unknown> = { ...(migrated ?? session) }
  const key = migrated ? newWorktreeId : oldWorktreeId
  const source = (field: (typeof LIST_FIELDS)[number] | (typeof VALUE_FIELDS)[number]): unknown =>
    migrated ? migrated[field]?.[key] : view[field]?.[key]
  const mergedLists: Record<string, unknown> = {}
  for (const field of LIST_FIELDS) {
    const record = view[field]
    if (!record || !(newWorktreeId in record)) {
      mergedLists[field] = source(field)
      continue
    }
    const kept: unknown[] = Array.isArray(record[newWorktreeId]) ? record[newWorktreeId] : []
    const keptIds = idsOf(kept)
    const rows = source(field)
    const moved: unknown[] = Array.isArray(rows) ? rows : []
    const merged = [...kept, ...moved.filter((row) => !keptIds.has(rowId(row)))]
    mergedLists[field] = merged
    const rest = { ...record }
    delete rest[migrated ? oldWorktreeId : newWorktreeId]
    next[field] = { ...rest, [key]: merged }
  }
  // The destination's active tab, layout and choices stand while its active tab is a merged row;
  // otherwise the source's do, so the window opens on a tab that exists.
  const activeTab = view.activeTabIdByWorktree?.[newWorktreeId]
  const keepDestination =
    typeof activeTab === 'string' &&
    LIST_FIELDS.some((field) => idsOf(mergedLists[field]).has(activeTab))
  for (const field of VALUE_FIELDS) {
    const record = view[field]
    if (!record || !(newWorktreeId in record)) {
      continue
    }
    const kept = record[newWorktreeId]
    const rest = { ...record }
    const value = keepDestination || !(oldWorktreeId in record) ? kept : source(field)
    delete rest[migrated ? oldWorktreeId : newWorktreeId]
    next[field] = { ...rest, [key]: value }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a shallow copy of a session with only worktree-keyed record fields re-keyed.
  return withReachableTabGroups(next as unknown as WorkspaceSessionState, key)
}

function layoutGroupIds(
  node: TabGroupLayoutNode | undefined,
  into = new Set<string>()
): Set<string> {
  if (node?.type === 'leaf') {
    into.add(node.groupId)
  } else if (node) {
    layoutGroupIds(node.first, into)
    layoutGroupIds(node.second, into)
  }
  return into
}

/** One side's layout was kept, so the other side's groups are in no leaf and would never render:
 *  fold their tabs into the kept layout's active (or first) group, as one group of the window. */
function withReachableTabGroups(
  session: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const groups = session.tabGroups?.[worktreeId]
  const inLayout = layoutGroupIds(session.tabGroupLayouts?.[worktreeId])
  const orphans = (groups ?? []).filter((group) => !inLayout.has(group.id))
  const activeGroupId = session.activeGroupIdByWorktree?.[worktreeId]
  const target =
    groups?.find((group) => group.id === activeGroupId && inLayout.has(group.id)) ??
    groups?.find((group) => inLayout.has(group.id))
  if (!groups || !target || orphans.length === 0) {
    return session
  }
  const orphanIds = new Set(orphans.map((group) => group.id))
  const tabOrder = [...target.tabOrder]
  for (const tabId of orphans.flatMap((group) => group.tabOrder)) {
    if (!tabOrder.includes(tabId)) {
      tabOrder.push(tabId)
    }
  }
  const nextGroups = groups
    .filter((group) => !orphanIds.has(group.id))
    .map((group) => (group.id === target.id ? { ...group, tabOrder } : group))
  const tabs = session.unifiedTabs?.[worktreeId]
  return {
    ...session,
    tabGroups: { ...session.tabGroups, [worktreeId]: nextGroups },
    // The layout and the active group can come from different sides; never name a folded group.
    ...(activeGroupId !== undefined && orphanIds.has(activeGroupId)
      ? { activeGroupIdByWorktree: { ...session.activeGroupIdByWorktree, [worktreeId]: target.id } }
      : {}),
    ...(tabs
      ? {
          unifiedTabs: {
            ...session.unifiedTabs,
            [worktreeId]: tabs.map((tab) =>
              orphanIds.has(tab.groupId) ? { ...tab, groupId: target.id } : tab
            )
          }
        }
      : {})
  }
}

/**
 * Before migrateWorktreeIdentity(old → new, { mergeDestination }) runs: lineage and UI rows the
 * destination already holds stay its own, so the move does not carry the source's over them.
 */
export function keepDestinationLineage(
  state: PersistedState,
  oldWorktreeId: string,
  newWorktreeId: string
): void {
  const oldWorkspaceKey = worktreeWorkspaceKey(oldWorktreeId)
  const newWorkspaceKey = worktreeWorkspaceKey(newWorktreeId)
  const ui = state.ui
  const uiRecords: (Record<string, unknown> | undefined)[] = [
    ui?.explorerDisplayRootByWorktree,
    ui?.gitGraphFiltersByWorktree,
    ui?.showDotfilesByWorktree,
    ui?.notificationsMutedByWorktree,
    ...Object.values(state.mobileClientTabSelectionsByDeviceId ?? {})
  ]
  if (newWorktreeId in state.worktreeLineageById) {
    delete state.worktreeLineageById[oldWorktreeId]
  }
  if (newWorkspaceKey in state.workspaceLineageByChildKey) {
    delete state.workspaceLineageByChildKey[oldWorkspaceKey]
  }
  if (state.crossStoreLineageByChildKey && newWorkspaceKey in state.crossStoreLineageByChildKey) {
    delete state.crossStoreLineageByChildKey[oldWorkspaceKey]
  }
  for (const record of uiRecords) {
    if (record && newWorktreeId in record) {
      delete record[oldWorktreeId]
    }
  }
}
