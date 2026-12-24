import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import {
  foldRepeatedEditorFiles,
  unsavedDraftFiles
} from '../../../shared/workspace-session/repeated-editor-files'
import { editorFileKey } from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  Tab,
  TabGroup,
  TabGroupLayoutNode
} from '../../../shared/workspace-layout/tab-groups/tab-types'
import { worktreeWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'

// Worktree-keyed lists keep the destination's rows first.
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
  if (typeof row !== 'object' || row === null) {
    return undefined
  }
  // Client-hosted browser page rows are keyed by browserPageId and carry no id.
  return 'id' in row ? row.id : 'browserPageId' in row ? row.browserPageId : undefined
}

function idsOf(list: unknown): Set<unknown> {
  return new Set(Array.isArray(list) ? list.map(rowId) : [])
}

function unsavedTextsByFile(files: PersistedOpenFile[] = []): Map<string, Set<string | undefined>> {
  const texts = new Map<string, Set<string | undefined>>()
  for (const file of files) {
    const held = texts.get(editorFileKey(file)) ?? new Set()
    unsavedDraftFiles([file]).forEach((draft) => held.add(draft.dirtyDraftContent))
    if (held.size > 0) {
      texts.set(editorFileKey(file), held)
    }
  }
  return texts
}

/** Both ids hold different unsaved text of one file: merging would strand one, which older builds drop. */
export function holdsClashingDrafts(
  session: WorkspaceSessionState | undefined,
  oneWorktreeId: string,
  otherWorktreeId: string
): boolean {
  const one = unsavedTextsByFile(session?.openFilesByWorktree?.[oneWorktreeId])
  const other = unsavedTextsByFile(session?.openFilesByWorktree?.[otherWorktreeId])
  return [...one].some(([key, texts]) => {
    const others = other.get(key)
    return (
      others !== undefined &&
      new Set([...texts, ...others]).size > Math.min(texts.size, others.size)
    )
  })
}

/** A group both sides hold lists the tabs of both, or the other side's would be in no strip. */
function mergeTabGroups(
  kept: TabGroup[] = [],
  moved: TabGroup[] = [],
  keptTabs: Tab[] = []
): TabGroup[] {
  const keptGroupOf = new Map(keptTabs.map((tab) => [tab.id, tab.groupId]))
  const movedById = new Map(moved.map((group) => [group.id, group]))
  const keptIds = new Set(kept.map((group) => group.id))
  return [
    ...kept.map((group) => {
      const other = movedById.get(group.id)
      if (!other) {
        return group
      }
      // A tab the kept rows place in another group stays there.
      const added = other.tabOrder.filter(
        (tabId) => (keptGroupOf.get(tabId) ?? group.id) === group.id
      )
      return { ...group, tabOrder: [...new Set([...group.tabOrder, ...added])] }
    }),
    ...moved.filter((group) => !keptIds.has(group.id))
  ]
}

/**
 * Fold the destination's rows under `newWorktreeId` into the source's under `oldWorktreeId`, so a
 * following migrateWorktreeIdentity moves one merged set instead of refusing on the collision.
 * The destination's rows come first; the source's follow unless the destination already has
 * them (a re-run adds nothing). Returns null when the session names no destination rows.
 */
export function foldWorktreeSessionDestination(
  session: WorkspaceSessionState,
  oldWorktreeId: string,
  newWorktreeId: string
): WorkspaceSessionState | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the worktree-keyed record fields listed above are read, each a Record<string, unknown> or undefined.
  const view = session as unknown as Readonly<Record<string, Keyed>>
  const touched = [...LIST_FIELDS, ...VALUE_FIELDS].filter(
    (field) => view[field] && newWorktreeId in (view[field] ?? {})
  )
  if (touched.length === 0) {
    return null
  }
  const next: Record<string, unknown> = { ...session }
  const mergedLists: Record<string, unknown> = {}
  for (const field of LIST_FIELDS) {
    const record = view[field]
    if (!record || !(newWorktreeId in record)) {
      mergedLists[field] = record?.[oldWorktreeId]
      continue
    }
    let merged: unknown[]
    if (field === 'openFilesByWorktree') {
      merged = foldRepeatedEditorFiles([
        ...(session[field]?.[newWorktreeId] ?? []),
        ...(session[field]?.[oldWorktreeId] ?? [])
      ])
    } else if (field === 'tabGroups') {
      merged = mergeTabGroups(
        session[field]?.[newWorktreeId],
        session[field]?.[oldWorktreeId],
        session.unifiedTabs?.[newWorktreeId]
      )
    } else {
      const kept: unknown[] = Array.isArray(record[newWorktreeId]) ? record[newWorktreeId] : []
      const keptIds = idsOf(kept)
      const moved: unknown[] = Array.isArray(record[oldWorktreeId]) ? record[oldWorktreeId] : []
      merged = [...kept, ...moved.filter((row) => !keptIds.has(rowId(row)))]
    }
    mergedLists[field] = merged
    const { [newWorktreeId]: _dropped, ...rest } = record
    next[field] = { ...rest, [oldWorktreeId]: merged }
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
    const { [newWorktreeId]: kept, ...rest } = record
    const value = keepDestination || !(oldWorktreeId in record) ? kept : record[oldWorktreeId]
    next[field] = { ...rest, [oldWorktreeId]: value }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a shallow copy of a session with only worktree-keyed record fields re-keyed.
  return withReachableTabGroups(next as unknown as WorkspaceSessionState, oldWorktreeId)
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
  const tabs = session.unifiedTabs?.[worktreeId]
  const groupOf = new Map(tabs?.map((tab) => [tab.id, tab.groupId]))
  const tabOrder = [...target.tabOrder]
  for (const tabId of orphans.flatMap((group) => group.tabOrder)) {
    const groupId = groupOf.get(tabId)
    const shownElsewhere = groupId !== undefined && inLayout.has(groupId)
    if (!shownElsewhere && !tabOrder.includes(tabId)) {
      tabOrder.push(tabId)
    }
  }
  const nextGroups = groups
    .filter((group) => !orphanIds.has(group.id))
    .map((group) => (group.id === target.id ? { ...group, tabOrder } : group))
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
