// Read frame view/facts directly from scoped store records instead of serializing the session (E2a); reuse save trimming for editor, group, browser and scrollback state.

import type { TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalLayoutSnapshot } from '../../../../../shared/workspace-layout/terminal-tab-types'
import {
  BROWSER_TAB_LAYOUT_FIELDS,
  BROWSER_TAB_WORKSPACE_FIELDS,
  type DesktopLayoutView,
  type LayoutContentFacts
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  childRecord,
  omitStoredFields,
  pickStoredFields
} from '../../../../../shared/workspace-layout/persistence/stored-record-fields'
import { pruneLocalTerminalScrollbackBuffers } from '../../../../../shared/workspace-session/workspace-session-terminal-buffers'
import {
  buildPersistedBrowserPagesByWorkspace,
  buildPersistedBrowserTabsByWorktree
} from '@/lib/workspace/persistence/workspace-session-browser-tabs'
import { buildEditorSessionData } from '@/lib/workspace/persistence/workspace-session'
import { buildUnifiedTabSessionData } from '@/lib/workspace/persistence/workspace-session-unified-tabs'
import type { AppState } from '../../types'

export type LayoutFrameStoreViewState = Pick<
  AppState,
  | 'activeRepoId'
  | 'activeWorktreeId'
  | 'activeTabId'
  | 'repos'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'layoutByWorktree'
  | 'openFiles'
  | 'editorDrafts'
  | 'terminalLayoutsByTabId'
  | 'localOnlyScrollbackByTabId'
  | 'browserTabsByWorktree'
  | 'browserPagesByWorkspace'
  | 'remoteBrowserPageHandlesByPageId'
  | 'activeTabIdByWorktree'
  | 'activeGroupIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeBrowserTabIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'markdownFrontmatterVisible'
>

function pickKeys<T>(map: Record<string, T>, keys: Iterable<string>): Record<string, T> {
  return Object.fromEntries([...keys].flatMap((key) => (key in map ? [[key, map[key]!]] : [])))
}

function readPanes(
  tabId: string,
  layout: TerminalLayoutSnapshot,
  view: DesktopLayoutView,
  facts: LayoutContentFacts
): void {
  view.panes[tabId] = { activeLeafId: layout.activeLeafId, expandedLeafId: layout.expandedLeafId }
  for (const leafId of new Set([
    ...Object.keys(layout.buffersByLeafId ?? {}),
    ...Object.keys(layout.scrollbackRefsByLeafId ?? {})
  ])) {
    const buffer = layout.buffersByLeafId?.[leafId]
    const scrollbackRef = layout.scrollbackRefsByLeafId?.[leafId]
    facts.scrollback[leafId] = {
      ...(buffer !== undefined ? { buffer } : {}),
      ...(scrollbackRef !== undefined ? { scrollbackRef } : {})
    }
  }
}

function focusedEmptyGroups(
  groupsByWorktree: Record<string, readonly TabGroup[]>,
  activeGroupIdByWorktree: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(activeGroupIdByWorktree).filter(([key, groupId]) =>
      groupsByWorktree[key]?.some((group) => group.id === groupId && group.tabOrder.length === 0)
    )
  )
}

/** The view and facts the frame slices of `keys` need; other workspaces' are left out. */
export function layoutViewAndFactsOfStore(
  state: LayoutFrameStoreViewState,
  keys: readonly string[]
): { view: DesktopLayoutView; facts: LayoutContentFacts } {
  const keySet = new Set(keys)
  const editor = buildEditorSessionData(
    state.openFiles.filter((file) => keySet.has(file.worktreeId)),
    state.editorDrafts,
    state.markdownFrontmatterVisible,
    pickKeys(state.activeFileIdByWorktree, keys),
    pickKeys(state.activeTabTypeByWorktree, keys)
  )
  const unifiedTabsByWorktree = pickKeys(state.unifiedTabsByWorktree, keys)
  const groupsByWorktree = pickKeys(state.groupsByWorktree, keys)
  const layoutByWorktree = pickKeys(state.layoutByWorktree, keys)
  const activeGroupIdByWorktree = pickKeys(state.activeGroupIdByWorktree, keys)
  const tabBar = buildUnifiedTabSessionData({
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree
  })
  // The builders read only these workspaces' entries of the selection maps.
  const view: DesktopLayoutView = {
    activeRepoId: state.activeRepoId,
    activeWorktreeId: state.activeWorktreeId,
    activeTabId: state.activeTabId,
    activeTabIdByWorktree: state.activeTabIdByWorktree,
    // A focused empty split group stays focused: main holds it until its first tab.
    activeGroupIdByWorktree: {
      ...tabBar.activeGroupIdByWorktree,
      ...focusedEmptyGroups(groupsByWorktree, activeGroupIdByWorktree)
    },
    activeFileIdByWorktree: editor.activeFileIdByWorktree,
    activeBrowserTabIdByWorktree: state.activeBrowserTabIdByWorktree,
    activeTabTypeByWorktree: editor.activeTabTypeByWorktree,
    markdownFrontmatterVisible: editor.markdownFrontmatterVisible,
    groups: {},
    lastFocusedAt: {},
    panes: {},
    editorDrafts: {}
  }
  const tabsByWorktree = pickKeys(state.tabsByWorktree, keys)
  const terminalTabIds = Object.values(tabsByWorktree).flatMap((rows) => rows.map((row) => row.id))
  const terminalLayoutsByTabId = pickKeys(state.terminalLayoutsByTabId, terminalTabIds)
  const localOnlyScrollbackByTabId = pickKeys(state.localOnlyScrollbackByTabId, terminalTabIds)
  // The save's scrollback trim reads only the rows and their pane trees.
  const terminals = pruneLocalTerminalScrollbackBuffers(
    { ...view, tabsByWorktree, terminalLayoutsByTabId, localOnlyScrollbackByTabId },
    state.repos
  )
  const browserTabs = buildPersistedBrowserTabsByWorktree(
    pickKeys(state.browserTabsByWorktree, keys)
  )
  const browserTabIds = Object.values(browserTabs ?? {}).flatMap((tabs) =>
    tabs.map((tab) => tab.id)
  )
  const facts: LayoutContentFacts = {
    localOnlyScrollbackByTabId: terminals.localOnlyScrollbackByTabId,
    browserPagesByWorkspace: buildPersistedBrowserPagesByWorkspace(
      pickKeys(state.browserPagesByWorkspace, browserTabIds),
      state.remoteBrowserPageHandlesByPageId,
      {}
    ),
    tabLabels: {},
    terminalRows: {},
    scrollback: {},
    browserTabs: {}
  }
  for (const key of keys) {
    const entries = tabBar.unifiedTabs?.[key] ?? []
    const terminalEntries = new Map(
      entries.flatMap((entry) =>
        entry.contentType === 'terminal' ? [[entry.entityId, entry]] : []
      )
    )
    for (const entry of entries) {
      if (entry.contentType !== 'terminal') {
        childRecord(facts.tabLabels, key)[entry.id] = entry.label
      }
      if (entry.lastFocusedAt !== undefined) {
        childRecord(view.lastFocusedAt, key)[entry.id] = entry.lastFocusedAt
      }
    }
    // The Loader keeps a repeated group id's first selection.
    for (const group of tabBar.tabGroups?.[key] ?? []) {
      childRecord(view.groups, key)[group.id] ??= {
        activeTabId: group.activeTabId,
        ...pickStoredFields(group, ['recentTabIds'])
      }
    }
    for (const row of tabsByWorktree[key] ?? []) {
      facts.terminalRows[row.id] = {
        title: terminalEntries.get(row.id)?.label ?? row.title,
        ...pickStoredFields(row, ['generation'])
      }
      const layout = terminals.terminalLayoutsByTabId[row.id]
      if (layout) {
        readPanes(row.id, layout, view, facts)
      }
    }
    for (const tab of browserTabs?.[key] ?? []) {
      childRecord(facts.browserTabs, key)[tab.id] = omitStoredFields(tab, [
        ...BROWSER_TAB_LAYOUT_FIELDS,
        ...BROWSER_TAB_WORKSPACE_FIELDS
      ])
    }
  }
  return { view, facts }
}
