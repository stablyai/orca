// Layout-owner builds: main writes the session.tabs rows of the workspaces it owns, and this window
// reports only what it shows of each (selection, focus, unsaved files) plus facts main lacks today.

import type { AppState } from '@/store/types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { ACTIVE_OWNER_FIELDS, OWNER_FIELDS, sameCatalogOwnership } from './catalog-owner-equality'
import type {
  ReportedWorkspaceView,
  WindowWorkspaceView
} from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import { buildBrowserPageInventory } from './browser-page-inventory'
import { buildMobileSessionWorktreeInputs } from './mobile-session-inputs'
import { isMobilePublishableBrowserWorkspace } from './mobile-session-surfaces'
import { getMobileSessionWorktreeIds, graphState } from './graph-state'
import type { MobileSessionPublicationInputs } from './types'
import {
  addressedDirtyViewWorkspaces,
  evaluateDirtyWindowViews,
  evaluateWorkspaceView,
  hasLaunchDraft,
  sameSources,
  type MemoizedView,
  type ViewMemo,
  type WindowViewReport
} from './window-workspace-view-delta'

export type { WindowViewReport } from './window-workspace-view-delta'

/** The store fields a selection view reads. */
export type SelectionState = {
  activeGroupIdByWorktree: Readonly<Record<string, string>>
  groupsByWorktree: Readonly<
    Record<string, readonly { id: string; activeTabId: string | null; recentTabIds?: string[] }[]>
  >
  tabsByWorktree: Readonly<Record<string, readonly { id: string }[]>>
  terminalLayoutsByTabId: Readonly<
    Record<string, { activeLeafId?: string | null; expandedLeafId?: string | null } | undefined>
  >
}

/** What a client shows of a workspace: its group, each group's tab, each terminal's panes. */
export type SelectionIds = {
  /** A group's shown or recent tab under the id the reported-to main knows it by. */
  tab: (tabId: string) => string
  /** A terminal tab's id as that main keys its panes (the tab's entity id). */
  terminal: (terminalTabId: string) => string
}

const SAME_IDS: SelectionIds = { tab: (id) => id, terminal: (id) => id }

export function workspaceSelectionView(
  state: SelectionState,
  worktreeId: string,
  ids: SelectionIds = SAME_IDS
): ReportedWorkspaceView {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {
      activeGroupId: null,
      activeTabByGroup: {},
      recentTabsByGroup: {},
      focusedLeafByTab: {},
      expandedLeafByTab: {}
    }
  }
  const view: Required<
    Pick<
      ReportedWorkspaceView,
      'activeTabByGroup' | 'recentTabsByGroup' | 'focusedLeafByTab' | 'expandedLeafByTab'
    >
  > = {
    activeTabByGroup: {},
    recentTabsByGroup: {},
    focusedLeafByTab: {},
    expandedLeafByTab: {}
  }
  for (const group of state.groupsByWorktree[worktreeId] ?? []) {
    view.activeTabByGroup[group.id] = group.activeTabId === null ? null : ids.tab(group.activeTabId)
    view.recentTabsByGroup[group.id] = (group.recentTabIds ?? []).map(ids.tab)
  }
  for (const tab of state.tabsByWorktree[worktreeId] ?? []) {
    const layout = state.terminalLayoutsByTabId[tab.id]
    if (layout) {
      const terminalId = ids.terminal(tab.id)
      view.focusedLeafByTab[terminalId] = layout.activeLeafId ?? null
      view.expandedLeafByTab[terminalId] = layout.expandedLeafId ?? null
    }
  }
  return { activeGroupId: state.activeGroupIdByWorktree[worktreeId] ?? null, ...view }
}

/** The window's view of one main-owned workspace. */
export function windowWorkspaceView(
  state: AppState,
  worktreeId: string,
  publication: MobileSessionPublicationInputs,
  ambiguousTerminalTabIds: ReadonlySet<string>
): WindowWorkspaceView {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {
      activeGroupId: null,
      activeTabByGroup: {},
      recentTabsByGroup: {},
      focusedLeafByTab: {},
      expandedLeafByTab: {}
    }
  }
  const view: WindowWorkspaceView = workspaceSelectionView(state, worktreeId)
  const editorFiles: NonNullable<WindowWorkspaceView['editorFiles']> = {}
  for (const file of publication.openFileIndexes.byWorktreeAndId.get(worktreeId)?.values() ?? []) {
    const draftVersion = publication.editorDraftVersionByFileId.get(file.id)
    if (file.isDirty || file.isUntitled || draftVersion) {
      editorFiles[file.id] = {
        ...(file.isDirty ? { isDirty: true } : {}),
        ...(file.isUntitled ? { isUntitled: true } : {}),
        ...(draftVersion ? { draftVersion } : {})
      }
    }
  }
  view.editorFiles = editorFiles
  const browsers = publication.browserTabsByWorktree[worktreeId] ?? []
  if (browsers.length === 0 && !hasLaunchDraft(state, worktreeId)) {
    return view
  }
  const inputs = buildMobileSessionWorktreeInputs(
    state,
    worktreeId,
    publication,
    ambiguousTerminalTabIds
  )
  const launchDrafts: NonNullable<WindowWorkspaceView['launchDrafts']> = {}
  for (const [paneKey, draft] of inputs.launchDraftByPaneKey) {
    if (draft.text.trim()) {
      launchDrafts[paneKey] = { text: draft.text, createdAt: draft.createdAt }
    }
  }
  return {
    ...view,
    ...(Object.keys(launchDrafts).length > 0 ? { launchDrafts } : {}),
    ...(inputs.browserWorkspaces.some(isMobilePublishableBrowserWorkspace)
      ? { browserPageInventory: buildBrowserPageInventory(inputs) }
      : {})
  }
}

/** Each workspace's last view by what it read, so a write to one workspace rebuilds only its view. */
let viewMemo: ViewMemo = {
  ownerSources: [],
  sources: null,
  state: null,
  publication: null,
  ambiguousTerminalTabIds: null,
  byWorkspace: new Map()
}

/** Each main-owned workspace's view that changed since main last took one; null when no source changed. */
export function changedWindowWorkspaceViews(
  state: AppState,
  publication: MobileSessionPublicationInputs,
  ambiguousTerminalTabIds: ReadonlySet<string>
): WindowViewReport | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  // Catalog owner fields affect every workspace; active-selection owner fields only affect prev/next activeWorktreeId.
  const catalogOwnerSources = OWNER_FIELDS.map((field) => state[field])
  const activeOwnerSources = ACTIVE_OWNER_FIELDS.map((field) => state[field])
  const sources = [
    state.groupsByWorktree,
    state.tabsByWorktree,
    state.unifiedTabsByWorktree,
    state.activeGroupIdByWorktree,
    state.terminalLayoutsByTabId,
    state.openFiles,
    publication.editorDraftVersionByFileId,
    publication.browserTabsByWorktree,
    state.browserPagesByWorkspace,
    state.browserCertificateFailuresByPageId,
    state.nativeChatLaunchDraftByTabId,
    ...catalogOwnerSources,
    ...activeOwnerSources
  ]
  const last = graphState.windowViewSources
  // Store slices are replaced, never edited: unchanged slices have no view to send.
  if (
    last &&
    last.length === sources.length &&
    last.every((source, at) => source === sources[at])
  ) {
    return null
  }
  const catalogOwnersSame =
    viewMemo.state !== null &&
    (sameSources(viewMemo.ownerSources, catalogOwnerSources) ||
      sameCatalogOwnership(viewMemo.state, state))
  const dirty =
    last !== null &&
    viewMemo.sources === last &&
    viewMemo.state !== null &&
    viewMemo.publication !== null &&
    viewMemo.ambiguousTerminalTabIds !== null &&
    catalogOwnersSame
      ? addressedDirtyViewWorkspaces(
          viewMemo.state,
          viewMemo.publication,
          viewMemo.ambiguousTerminalTabIds,
          state,
          publication,
          ambiguousTerminalTabIds
        )
      : null
  if (dirty !== null) {
    let activeOwnerDirty: Set<string> | undefined
    if (
      viewMemo.state!.activeWorktreeId !== state.activeWorktreeId ||
      viewMemo.state!.activeWorkspaceExecutionHostId !== state.activeWorkspaceExecutionHostId
    ) {
      activeOwnerDirty = new Set<string>()
      if (viewMemo.state!.activeWorktreeId) {
        activeOwnerDirty.add(viewMemo.state!.activeWorktreeId)
        dirty.add(viewMemo.state!.activeWorktreeId)
      }
      if (state.activeWorktreeId) {
        activeOwnerDirty.add(state.activeWorktreeId)
        dirty.add(state.activeWorktreeId)
      }
    }
    return evaluateDirtyWindowViews(
      dirty,
      viewMemo,
      state,
      publication,
      ambiguousTerminalTabIds,
      catalogOwnerSources,
      sources,
      windowWorkspaceView,
      activeOwnerDirty
    )
  }
  const activeOwnersSame =
    viewMemo.state !== null &&
    viewMemo.state.activeWorktreeId === state.activeWorktreeId &&
    viewMemo.state.activeWorkspaceExecutionHostId === state.activeWorkspaceExecutionHostId
  const memo = new Map<string, MemoizedView>()
  const sent = new Map<string, string>()
  const views: Record<string, WindowWorkspaceView> = {}
  for (const worktreeId of getMobileSessionWorktreeIds(state, publication.browserTabsByWorktree)) {
    const ownerSameForWorktree =
      catalogOwnersSame &&
      (activeOwnersSame ||
        (worktreeId !== viewMemo.state?.activeWorktreeId && worktreeId !== state.activeWorktreeId))
    const entry = evaluateWorkspaceView(
      state,
      worktreeId,
      publication,
      ambiguousTerminalTabIds,
      ownerSameForWorktree,
      viewMemo.byWorkspace.get(worktreeId),
      windowWorkspaceView
    )
    memo.set(worktreeId, entry)
    if (!entry.shown) {
      continue
    }
    sent.set(worktreeId, entry.shown.json)
    if (graphState.publishedWindowViews.get(worktreeId) !== entry.shown.json) {
      views[worktreeId] = entry.shown.view
    }
  }
  viewMemo = {
    ownerSources: catalogOwnerSources,
    sources: null,
    state,
    publication,
    ambiguousTerminalTabIds,
    byWorkspace: memo
  }
  return {
    views,
    sent,
    ownerSources: catalogOwnerSources,
    sources,
    state,
    publication,
    ambiguousTerminalTabIds
  }
}

/** Main took the report: later ones send only what changes from it. */
export function commitWindowViewReport(report: WindowViewReport | null): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  if (report) {
    if (report.sent) {
      graphState.publishedWindowViews = report.sent
    } else if (report.sentDelta) {
      for (const [worktreeId, json] of report.sentDelta) {
        if (json === null) {
          graphState.publishedWindowViews.delete(worktreeId)
        } else {
          graphState.publishedWindowViews.set(worktreeId, json)
        }
      }
    }
    if (report.memoDelta) {
      for (const [worktreeId, entry] of report.memoDelta) {
        if (entry === null) {
          viewMemo.byWorkspace.delete(worktreeId)
        } else {
          viewMemo.byWorkspace.set(worktreeId, entry)
        }
      }
    }
    viewMemo.ownerSources = report.ownerSources
    viewMemo.sources = report.sources
    viewMemo.state = report.state
    viewMemo.publication = report.publication
    viewMemo.ambiguousTerminalTabIds = report.ambiguousTerminalTabIds
    graphState.windowViewSources = report.sources
  }
}
