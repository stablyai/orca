// Canonical terminal row & pane-layout matcher for hydrated workspace reuse.

import type { AppState } from '@/store/types'
import type { WorkspaceLayoutCache } from '@/store/workspace-layout/workspace-layout-cache'
import { terminalLayoutsPatch } from '@/store/workspace-layout/frames/workspace-layout-frame-store-patch'
import { recordDraft, tabBucketDraft } from '@/store/record-transitions/keyed-record-transitions'
import type { LayoutFrameBuildPatch } from './workspace-layout-frame-builds'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import { isTerminalLeafId } from '../../../../../shared/workspace-layout/stable-pane-id'
import { collectLayoutLeafIdsInOrder } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { sanitizeTerminalLayoutPaneTitles } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-title-sanitization'
import { TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT } from '../../../../../shared/terminal/replay/terminal-scrollback-limits'
import { isUtf8ByteLengthWithinLimit } from '../../../../../shared/text/utf8-byte-limits'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { PublishedTab } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  isPendingPaneStartStatus,
  resolvePtyBoundActiveLeafId
} from '@/components/terminal-pane/layout/ownership/terminal-layout-active-leaf'
import { clearTransientTerminalState } from '@/store/terminals/hydration/terminal-transient-state'

function sameLeafStringMap(
  current: Record<string, string> | undefined,
  expected: ReadonlyMap<string, string>
): boolean {
  if (expected.size === 0) {
    return current === undefined || Object.keys(current).length === 0
  }
  if (!current || Object.keys(current).length !== expected.size) {
    return false
  }
  for (const [leafId, value] of expected) {
    if (current[leafId] !== value) {
      return false
    }
  }
  return true
}

export function matchesTerminalTab(
  state: AppState,
  row: TerminalTab,
  uTab: Tab,
  published: PublishedTab,
  key: string,
  sortOrder: number,
  seenPtyIds: Set<string>,
  stripLastGridsTabIds: string[]
): boolean {
  const terminal = published.terminal
  if (
    !terminal?.root ||
    row.id !== published.entityId ||
    row.worktreeId !== key ||
    row.sortOrder !== sortOrder ||
    row.createdAt !== published.createdAt ||
    row.customTitle !== published.customTitle ||
    row.color !== published.color ||
    row.isPinned !== published.isPinned ||
    row.viewMode !== published.viewMode ||
    row.defaultTitle !== terminal.defaultTitle ||
    row.shellOverride !== terminal.shellOverride ||
    row.forceHostRuntime !== terminal.forceHostRuntime ||
    row.startupCwd !== terminal.startupCwd ||
    !sameJson(row.launchAgent, terminal.launchAgent) ||
    row.generatedTitle !== published.generatedTitle ||
    row.quickCommandLabel !== (published.quickCommandLabel?.trim() || undefined) ||
    !sameJson(row.aiVaultTitle, published.aiVaultTitle) ||
    uTab.label !== row.title ||
    clearTransientTerminalState(row, sortOrder).title !== row.title ||
    row.id in state.localOnlyScrollbackByTabId
  ) {
    return false
  }
  const currentLayout = state.terminalLayoutsByTabId[row.id]
  if (
    !currentLayout?.root ||
    currentLayout.chatLeafId !== terminal.chatLeafId ||
    (currentLayout.root !== terminal.root && !sameJson(currentLayout.root, terminal.root))
  ) {
    return false
  }
  const leafIds = collectLayoutLeafIdsInOrder(terminal.root)
  if (leafIds.length === 0 || leafIds.length !== terminal.panes.length) {
    return false
  }
  const leafIdSet = new Set<string>()
  const expectedPtys = new Map<string, string>()
  const expectedTitles = new Map<string, string>()
  for (let i = 0; i < leafIds.length; i += 1) {
    const leafId = leafIds[i]!
    const pane = terminal.panes[i]!
    if (
      pane.leafId !== leafId ||
      leafIdSet.has(leafId) ||
      !isTerminalLeafId(leafId) ||
      pane.liveTitle !== undefined ||
      isPendingPaneStartStatus(pane.status)
    ) {
      return false
    }
    leafIdSet.add(leafId)
    if (pane.ptyId !== undefined) {
      if (seenPtyIds.has(pane.ptyId)) {
        return false
      }
      seenPtyIds.add(pane.ptyId)
      expectedPtys.set(leafId, pane.ptyId)
    }
    if (pane.title !== undefined) {
      expectedTitles.set(leafId, pane.title)
    }
  }
  if (!sameLeafStringMap(currentLayout.ptyIdsByLeafId, expectedPtys)) {
    return false
  }
  const expectedTitlesRecord =
    expectedTitles.size > 0 ? Object.fromEntries(expectedTitles) : undefined
  const sanitizedExpected = sanitizeTerminalLayoutPaneTitles(
    {
      root: terminal.root,
      activeLeafId: currentLayout.activeLeafId,
      expandedLeafId: currentLayout.expandedLeafId,
      ...(expectedTitlesRecord ? { titlesByLeafId: expectedTitlesRecord } : {})
    },
    row
  )
  if (!sameJson(currentLayout.titlesByLeafId, sanitizedExpected.titlesByLeafId)) {
    return false
  }
  const resolvedActiveLeafId = resolvePtyBoundActiveLeafId({
    root: currentLayout.root,
    activeLeafId: currentLayout.activeLeafId,
    ptyIdsByLeafId: currentLayout.ptyIdsByLeafId
  })
  if (
    resolvedActiveLeafId !== currentLayout.activeLeafId ||
    (currentLayout.expandedLeafId !== null &&
      (!currentLayout.expandedLeafId || !leafIdSet.has(currentLayout.expandedLeafId)))
  ) {
    return false
  }
  if (currentLayout.buffersByLeafId) {
    const entries = Object.entries(currentLayout.buffersByLeafId)
    if (
      row.ptyId !== null ||
      entries.length === 0 ||
      entries.some(
        ([leafId, buffer]) =>
          !leafIdSet.has(leafId) ||
          !isUtf8ByteLengthWithinLimit(buffer, TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT)
      )
    ) {
      return false
    }
  }
  if (currentLayout.scrollbackRefsByLeafId) {
    const refKeys = Object.keys(currentLayout.scrollbackRefsByLeafId)
    if (row.ptyId !== null || refKeys.length === 0 || refKeys.some((id) => !leafIdSet.has(id))) {
      return false
    }
  }
  if (currentLayout.lastGridsByLeafId !== undefined || currentLayout.ptyIdsByLeafId === undefined) {
    stripLastGridsTabIds.push(row.id)
  }
  return true
}

/** Normalize hydrated terminal layouts and unified tabs on reused workspaces so they match full builds byte-for-byte. */
export function normalizeReusedHydratedPatch(
  state: Pick<AppState, 'terminalLayoutsByTabId' | 'unifiedTabsByWorktree'>,
  cache: WorkspaceLayoutCache,
  terminalTabIds: readonly string[],
  unifiedWorkspaces: readonly string[]
): LayoutFrameBuildPatch {
  let patch: LayoutFrameBuildPatch = {}
  if (terminalTabIds.length > 0) {
    const draft = recordDraft(state.terminalLayoutsByTabId)
    for (const tabId of terminalTabIds) {
      const current = draft.get(tabId)
      if (!current) {
        continue
      }
      const { lastGridsByLeafId: _dropped, ...withoutGrids } = current
      draft.set(
        tabId,
        withoutGrids.ptyIdsByLeafId === undefined
          ? { ...withoutGrids, ptyIdsByLeafId: {} }
          : withoutGrids
      )
    }
    patch = terminalLayoutsPatch(state, draft.finish())
  }
  if (unifiedWorkspaces.length > 0) {
    const uDraft = tabBucketDraft(state.unifiedTabsByWorktree)
    for (const key of unifiedWorkspaces) {
      const current = uDraft.get(key)
      const layout = cache[key]
      if (!current || !layout) {
        continue
      }
      let changed = false
      const next = current.map((tab, i) => {
        const pt = layout.tabs[i]!
        const needExec = tab.executionHostId === undefined && pt.executionHostId !== undefined
        const needVm = tab.viewMode === undefined && pt.viewMode === 'terminal'
        if (!needExec && !needVm) {
          return tab
        }
        changed = true
        return {
          ...tab,
          ...(needExec ? { executionHostId: pt.executionHostId } : {}),
          ...(needVm ? { viewMode: pt.viewMode } : {})
        }
      })
      if (changed) {
        uDraft.set(key, next)
      }
    }
    const unifiedTabsByWorktree = uDraft.finish()
    if (unifiedTabsByWorktree !== state.unifiedTabsByWorktree) {
      patch = { ...patch, unifiedTabsByWorktree }
    }
  }
  return patch
}

function pickRecordKeys<V>(record: Record<string, V>, keys: readonly string[]): Record<string, V> {
  const next: Record<string, V> = {}
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      next[key] = record[key]!
    }
  }
  return next
}

/** Narrow a store snapshot to `keys` before `fullLayoutFrameBuildPatch` avoids serializing already-reused workspaces. */
export function scopeStateForFullBuild(state: AppState, keys: readonly string[]): AppState {
  const built = new Set(keys)
  const tabsByWorktree = pickRecordKeys(state.tabsByWorktree, keys)
  const browserTabsByWorktree = pickRecordKeys(state.browserTabsByWorktree, keys)
  const termTabIds: string[] = []
  const browserTabIds: string[] = []
  for (const key of keys) {
    const termRows = tabsByWorktree[key]
    if (termRows) {
      for (const row of termRows) {
        termTabIds.push(row.id)
      }
    }
    const browserRows = browserTabsByWorktree[key]
    if (browserRows) {
      for (const row of browserRows) {
        browserTabIds.push(row.id)
      }
    }
  }
  const terminalLayoutsByTabId = pickRecordKeys(state.terminalLayoutsByTabId, termTabIds)
  const localOnlyScrollbackByTabId = pickRecordKeys(state.localOnlyScrollbackByTabId, termTabIds)
  const activeTabIdByWorktree = pickRecordKeys(state.activeTabIdByWorktree, keys)
  const unifiedTabsByWorktree = pickRecordKeys(state.unifiedTabsByWorktree, keys)
  const groupsByWorktree = pickRecordKeys(state.groupsByWorktree, keys)
  const layoutByWorktree = pickRecordKeys(state.layoutByWorktree, keys)
  const activeGroupIdByWorktree = pickRecordKeys(state.activeGroupIdByWorktree, keys)
  const openFiles = state.openFiles.filter((file) => built.has(file.worktreeId))
  const activeFileIdByWorktree = pickRecordKeys(state.activeFileIdByWorktree, keys)
  const activeTabTypeByWorktree = pickRecordKeys(state.activeTabTypeByWorktree, keys)
  const browserPagesByWorkspace = pickRecordKeys(state.browserPagesByWorkspace, browserTabIds)
  const activeBrowserTabIdByWorktree = pickRecordKeys(state.activeBrowserTabIdByWorktree, keys)
  return {
    ...state,
    tabsByWorktree,
    terminalLayoutsByTabId,
    localOnlyScrollbackByTabId,
    activeTabIdByWorktree,
    unifiedTabsByWorktree,
    groupsByWorktree,
    layoutByWorktree,
    activeGroupIdByWorktree,
    openFiles,
    activeFileIdByWorktree,
    activeTabTypeByWorktree,
    browserTabsByWorktree,
    browserPagesByWorkspace,
    activeBrowserTabIdByWorktree,
    browserUrlHistory: [],
    workspaceDocHistory: [],
    lastVisitedAtByWorktreeId: {},
    defaultTerminalTabsAppliedByWorktreeId: {}
  }
}
