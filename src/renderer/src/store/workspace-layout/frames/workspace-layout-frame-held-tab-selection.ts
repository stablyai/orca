// Resolve per-workspace active tab selections when optimistic held tabs are preserved or dropped over a frame build.

import {
  TAB_CONTENT_TRAITS,
  toVisibleTabType,
  type Tab,
  type WorkspaceVisibleTabType
} from '#shared/workspace-layout/tab-groups/tab-types'
import { isEditorTabContentType } from '../../slices/editor/tabs/editor-tab-content-type'
import type { HeldDrawnTabs } from './workspace-layout-frame-held-tabs'
import type { LayoutFrameSlices } from './workspace-layout-frame-slices'
import type { LayoutFrameStoreState } from './workspace-layout-frame-store-patch'

export type HeldTabSelection = {
  terminal: string | null | undefined
  browser: string | null | undefined
  file: string | null | undefined
  tabType: WorkspaceVisibleTabType | undefined
}

const idOf = (record: { id: string }): string => record.id

function entityIds(tabs: readonly Tab[], kind: (tab: Tab) => boolean): Set<string> {
  return new Set(tabs.filter(kind).map((tab) => tab.entityId))
}

function heldActiveId(
  drawnId: string | null | undefined,
  builtId: string | null | undefined,
  heldSet: ReadonlySet<string>,
  validIds: ReadonlySet<string>,
  fallbackId: string | undefined
): string | null | undefined {
  if (drawnId && heldSet.has(drawnId) && validIds.has(drawnId)) {
    return drawnId
  }
  if (builtId && heldSet.has(builtId) && !validIds.has(builtId)) {
    return drawnId && validIds.has(drawnId) ? drawnId : fallbackId
  }
  return builtId
}

function heldActiveTabType(
  drawnType: WorkspaceVisibleTabType | undefined,
  builtType: WorkspaceVisibleTabType | undefined,
  heldActive: {
    terminal: boolean
    browser: boolean
    editor: boolean
    renderableType: WorkspaceVisibleTabType | undefined
    hasClosedBrowser: boolean
    hasBrowsers: boolean
  }
): WorkspaceVisibleTabType | undefined {
  if (
    (drawnType === 'browser' && heldActive.browser) ||
    (drawnType === 'editor' && heldActive.editor) ||
    (drawnType === 'terminal' && heldActive.terminal)
  ) {
    return drawnType
  }
  if (heldActive.renderableType) {
    return heldActive.renderableType
  }
  if (builtType === 'browser' && heldActive.hasClosedBrowser && !heldActive.hasBrowsers) {
    return drawnType !== 'browser' ? drawnType : undefined
  }
  return builtType
}

function selectionForWorkspace(
  state: LayoutFrameStoreState,
  frameSlices: LayoutFrameSlices,
  built: LayoutFrameSlices,
  key: string,
  held: HeldDrawnTabs
): HeldTabSelection | null {
  const isHeld = (tab: Tab): boolean =>
    held.isTabHeld(key, tab.id) || held.isTabHeld(key, tab.entityId)
  const heldTabs = [
    ...(state.unifiedTabsByWorktree[key] ?? []),
    ...(frameSlices.unifiedTabsByWorktree[key] ?? [])
  ].filter(isHeld)
  if (heldTabs.length === 0) {
    return null
  }
  const terminals = entityIds(heldTabs, (tab) => tab.contentType === 'terminal')
  const browsers = entityIds(heldTabs, (tab) => tab.contentType === 'browser')
  const files = entityIds(heldTabs, (tab) => isEditorTabContentType(tab.contentType))
  const nextTabs = built.tabsByWorktree[key]
  const nextBrowserTabs = built.browserTabsByWorktree[key]
  const nextTabIds = new Set((nextTabs ?? []).map(idOf))
  const nextBrowserIds = new Set((nextBrowserTabs ?? []).map(idOf))
  const drawnFiles = new Set(
    (files.size > 0 ? state.openFiles : []).filter((file) => file.worktreeId === key).map(idOf)
  )
  const drawnBrowsers = new Set((state.browserTabsByWorktree[key] ?? []).map(idOf))
  const hasClosedBrowser = [...browsers].some((id) => !drawnBrowsers.has(id))
  const nextFileIds = new Set([
    ...built.openFiles.filter((file) => file.worktreeId === key).map(idOf),
    ...[...files].filter((id) => drawnFiles.has(id))
  ])
  const terminal = heldActiveId(
    state.activeTabIdByWorktree[key],
    built.activeTabIdByWorktree[key],
    terminals,
    nextTabIds,
    nextTabs?.[0]?.id
  )
  const browser = heldActiveId(
    state.activeBrowserTabIdByWorktree[key],
    built.activeBrowserTabIdByWorktree[key],
    browsers,
    nextBrowserIds,
    nextBrowserTabs?.[0]?.id
  )
  const file = heldActiveId(
    state.activeFileIdByWorktree[key],
    built.activeFileIdByWorktree[key],
    files,
    nextFileIds,
    undefined
  )
  const builtGroups = built.groupsByWorktree[key] ?? []
  const activeGroupId = built.activeGroupIdByWorktree[key]
  const activeGroup =
    (activeGroupId ? builtGroups.find((group) => group.id === activeGroupId) : undefined) ??
    builtGroups[0]
  const activeTabId = activeGroup?.activeTabId
  const activeHeldTab = activeTabId
    ? built.unifiedTabsByWorktree[key]?.find((tab) => tab.id === activeTabId && isHeld(tab))
    : undefined
  const renderableType =
    activeHeldTab && TAB_CONTENT_TRAITS[activeHeldTab.contentType].renderableWithoutRecord
      ? toVisibleTabType(activeHeldTab.contentType)
      : undefined
  const tabType = heldActiveTabType(
    state.activeTabTypeByWorktree[key],
    built.activeTabTypeByWorktree[key],
    {
      terminal: !!terminal && terminals.has(terminal) && nextTabIds.has(terminal),
      browser: !!browser && browsers.has(browser) && nextBrowserIds.has(browser),
      editor: !!file && files.has(file) && drawnFiles.has(file),
      renderableType,
      hasClosedBrowser,
      hasBrowsers: nextBrowserIds.size > 0
    }
  )
  return { terminal, browser, file, tabType }
}

/** Per-workspace reconciled active selections for workspaces with held optimistic tabs. */
export function heldTabSelectionsByWorktree(
  state: LayoutFrameStoreState,
  frameSlices: LayoutFrameSlices,
  built: LayoutFrameSlices,
  keys: readonly string[],
  held: HeldDrawnTabs
): ReadonlyMap<string, HeldTabSelection> {
  const byWorktree = new Map<string, HeldTabSelection>()
  for (const key of keys) {
    const selection = selectionForWorkspace(state, frameSlices, built, key, held)
    if (selection) {
      byWorktree.set(key, selection)
    }
  }
  return byWorktree
}
