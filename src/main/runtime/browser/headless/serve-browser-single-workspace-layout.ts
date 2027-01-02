import { randomUUID } from 'node:crypto'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import { applyLayoutCommand } from '#shared/workspace-layout/workspace-layout-commands'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import {
  loadWorkspaceLayoutParts,
  loadWorkspaceLayoutWithoutReport
} from '#shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '#shared/workspace-layout/layout-fallback-counters'
import type { LoadedWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-load-types'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'

function replaceWorkspaceEntry<T>(
  record: Record<string, T> | undefined,
  worktreeId: string,
  nextValue: T | undefined
): Record<string, T> | undefined {
  if (nextValue === undefined) {
    if (!record || !Object.hasOwn(record, worktreeId)) {
      return record
    }
    const { [worktreeId]: _removed, ...rest } = record
    return rest
  }
  return { ...record, [worktreeId]: nextValue }
}

/** True when any terminal row in this workspace is unnamed by its tab bar or also listed under another workspace. */
function hasSharedOrUnplacedTerminalRow(
  session: WorkspaceSessionState,
  worktreeId: string
): boolean {
  const rows = session.tabsByWorktree?.[worktreeId]
  if (!rows || rows.length === 0) {
    return false
  }
  const named = new Set<string>()
  for (const entry of session.unifiedTabs?.[worktreeId] ?? []) {
    if (entry.contentType === 'terminal') {
      named.add(entry.entityId)
    }
  }
  for (const group of session.tabGroups?.[worktreeId] ?? []) {
    for (const tabId of group.tabOrder) {
      named.add(tabId)
    }
  }
  const rowIds = new Set<string>()
  for (const row of rows) {
    if (!named.has(row.id)) {
      return true
    }
    rowIds.add(row.id)
  }
  for (const [otherKey, otherRows] of Object.entries(session.tabsByWorktree ?? {})) {
    if (otherKey === worktreeId) {
      continue
    }
    if (otherRows.some((row) => rowIds.has(row.id))) {
      return true
    }
  }
  return false
}

/** Build a single-workspace session containing zero unrelated worktree entries so structuredClone stays O(1). */
function minimalSingleWorkspaceSession(
  session: WorkspaceSessionState,
  worktreeId: string
): WorkspaceSessionState {
  const rows = session.tabsByWorktree?.[worktreeId]
  const terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] = {}
  let remoteSessionIdsByTabId: Record<string, string> | undefined
  if (rows) {
    for (const row of rows) {
      const layout = session.terminalLayoutsByTabId?.[row.id]
      if (layout) {
        terminalLayoutsByTabId[row.id] = layout
      }
      const remoteId = session.remoteSessionIdsByTabId?.[row.id]
      if (remoteId !== undefined) {
        remoteSessionIdsByTabId ??= {}
        remoteSessionIdsByTabId[row.id] = remoteId
      }
    }
  }
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: rows ? { [worktreeId]: rows } : {},
    terminalLayoutsByTabId,
    ...(remoteSessionIdsByTabId ? { remoteSessionIdsByTabId } : {}),
    ...(session.unifiedTabs?.[worktreeId]
      ? { unifiedTabs: { [worktreeId]: session.unifiedTabs[worktreeId] } }
      : {}),
    ...(session.tabGroups?.[worktreeId]
      ? { tabGroups: { [worktreeId]: session.tabGroups[worktreeId] } }
      : {}),
    ...(session.tabGroupLayouts?.[worktreeId]
      ? { tabGroupLayouts: { [worktreeId]: session.tabGroupLayouts[worktreeId] } }
      : {}),
    ...(session.openFilesByWorktree?.[worktreeId]
      ? { openFilesByWorktree: { [worktreeId]: session.openFilesByWorktree[worktreeId] } }
      : {}),
    ...(session.browserTabsByWorktree?.[worktreeId]
      ? { browserTabsByWorktree: { [worktreeId]: session.browserTabsByWorktree[worktreeId] } }
      : {})
  }
}

/** Load, apply a single-workspace layout command, and merge only that workspace's maps back into the partition. */
export function applySingleWorkspaceBrowserLayout(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  worktreeId: string,
  command: LayoutCommand,
  now: number,
  customizeFacts?: (facts: LoadedWorkspaceLayout['facts']) => LoadedWorkspaceLayout['facts'],
  updateBrowserPages?: (
    pages: WorkspaceSessionState['browserPagesByWorkspace']
  ) => WorkspaceSessionState['browserPagesByWorkspace'],
  options?: { browserTabsOnly?: boolean; equalizeGroupSplits?: boolean }
): WorkspaceSessionState | null {
  // Shared or unplaced terminal rows may belong to another workspace; fall back to a whole load so ownership stays exact.
  if (hasSharedOrUnplacedTerminalRow(session, worktreeId)) {
    recordLayoutFallback('serve_browser_layout.whole_partition_fallback')
    const loaded = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
    const applied = applyLayoutCommand(loaded.layout, command, {
      mintId: randomUUID,
      mintLeafId: randomUUID,
      now: () => now,
      equalizeGroupSplits: options?.equalizeGroupSplits
    })
    if (!applied.ok) {
      return null
    }
    const baseFacts = customizeFacts ? customizeFacts(loaded.facts) : loaded.facts
    const browserPagesByWorkspace = updateBrowserPages
      ? updateBrowserPages(baseFacts.browserPagesByWorkspace)
      : baseFacts.browserPagesByWorkspace
    return saveWorkspaceLayout({
      ...loaded,
      layout: applied.model,
      facts: { ...baseFacts, browserPagesByWorkspace }
    })
  }
  const slice = minimalSingleWorkspaceSession(session, worktreeId)
  const { loaded } = loadWorkspaceLayoutParts(hostId, slice, nameBasedLoadContext())
  const applied = applyLayoutCommand(loaded.layout, command, {
    mintId: randomUUID,
    mintLeafId: randomUUID,
    now: () => now,
    equalizeGroupSplits: options?.equalizeGroupSplits
  })
  if (!applied.ok) {
    return null
  }
  const saved = saveWorkspaceLayout({
    ...loaded,
    layout: applied.model,
    facts: customizeFacts ? customizeFacts(loaded.facts) : loaded.facts
  })
  const browserTabsByWorktree = replaceWorkspaceEntry(
    session.browserTabsByWorktree,
    worktreeId,
    saved.browserTabsByWorktree?.[worktreeId]
  )
  if (options?.browserTabsOnly) {
    return {
      ...session,
      ...(browserTabsByWorktree !== undefined ? { browserTabsByWorktree } : {})
    }
  }
  const unifiedTabs = replaceWorkspaceEntry(
    session.unifiedTabs,
    worktreeId,
    saved.unifiedTabs?.[worktreeId]
  )
  const tabGroups = replaceWorkspaceEntry(
    session.tabGroups,
    worktreeId,
    saved.tabGroups?.[worktreeId]
  )
  const tabGroupLayouts = replaceWorkspaceEntry(
    session.tabGroupLayouts,
    worktreeId,
    saved.tabGroupLayouts?.[worktreeId]
  )
  const browserPagesByWorkspace = updateBrowserPages
    ? updateBrowserPages(session.browserPagesByWorkspace)
    : session.browserPagesByWorkspace
  return {
    ...session,
    ...(unifiedTabs !== undefined ? { unifiedTabs } : {}),
    ...(tabGroups !== undefined ? { tabGroups } : {}),
    ...(tabGroupLayouts !== undefined ? { tabGroupLayouts } : {}),
    ...(browserTabsByWorktree !== undefined ? { browserTabsByWorktree } : {}),
    ...(browserPagesByWorkspace !== undefined ? { browserPagesByWorkspace } : {})
  }
}
