// Layout-owner builds: main writes the session.tabs rows of the workspaces it owns, and this window
// reports only what it shows of each (selection, focus, unsaved files) plus facts main lacks today.

import type { AppState } from '@/store/types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { ACTIVE_OWNER_FIELDS, OWNER_FIELDS } from './mobile-session-dirty-workspaces'
import type {
  ReportedWorkspaceView,
  WindowWorkspaceView
} from '../../../../shared/workspace-layout/workspace-layout-reported-view'
import { buildBrowserPageInventory } from './browser-page-inventory'
import { buildMobileSessionWorktreeInputs } from './mobile-session-inputs'
import { isMobilePublishableBrowserWorkspace } from './mobile-session-surfaces'
import { mainListsWorkspaceTerminals } from './main-owned-terminal-list'
import { getMobileSessionWorktreeIds, graphState } from './graph-state'
import type { MobileSessionPublicationInputs } from './types'
import { verifyMemoizedView } from '../workspace-layout/testing/renderer-memo-oracles'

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

function hasLaunchDraft(state: AppState, worktreeId: string): boolean {
  const drafts = state.nativeChatLaunchDraftByTabId ?? {}
  return (state.tabsByWorktree[worktreeId] ?? []).some((tab) => {
    const draft = drafts[tab.id]
    return !!draft && !draft.resolved
  })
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

type MemoizedView = {
  /** Whether main lists the workspace's terminals, as of the memo's owner sources. */
  listed: boolean
  /** What the view reads; null for a view this memo does not keep (browsers, launch drafts). */
  inputs: readonly unknown[] | null
  shown: { view: WindowWorkspaceView; json: string } | null
}

/** Each workspace's last view by what it read, so a write to one workspace rebuilds only its view. */
let viewMemo: { ownerSources: readonly unknown[]; byWorkspace: Map<string, MemoizedView> } = {
  ownerSources: [],
  byWorkspace: new Map()
}

const sameSources = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((source, at) => source === b[at])

/** Every record a plain view (no browsers, no launch draft) reads for this workspace. */
function viewInputs(
  state: AppState,
  worktreeId: string,
  publication: MobileSessionPublicationInputs
): unknown[] | null {
  if (
    (publication.browserTabsByWorktree[worktreeId]?.length ?? 0) > 0 ||
    hasLaunchDraft(state, worktreeId)
  ) {
    return null
  }
  const tabs = state.tabsByWorktree[worktreeId]
  const inputs: unknown[] = [
    state.groupsByWorktree[worktreeId],
    tabs,
    state.activeGroupIdByWorktree[worktreeId]
  ]
  for (const tab of tabs ?? []) {
    inputs.push(state.terminalLayoutsByTabId[tab.id])
  }
  for (const file of publication.openFileIndexes.byWorktreeAndId.get(worktreeId)?.values() ?? []) {
    inputs.push(file, publication.editorDraftVersionByFileId.get(file.id))
  }
  return inputs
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
  // What decides whether main lists a workspace's terminals (mainListsWorkspaceTerminals).
  const ownerSources = [...OWNER_FIELDS, ...ACTIVE_OWNER_FIELDS].map((field) => state[field])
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
    ...ownerSources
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
  const ownersSame = sameSources(viewMemo.ownerSources, ownerSources)
  const memo = new Map<string, MemoizedView>()
  const sent = new Map<string, string>()
  const views: Record<string, WindowWorkspaceView> = {}
  for (const worktreeId of getMobileSessionWorktreeIds(state, publication.browserTabsByWorktree)) {
    const previous = viewMemo.byWorkspace.get(worktreeId)
    const listed =
      ownersSame && previous ? previous.listed : mainListsWorkspaceTerminals(state, worktreeId)
    if (!listed) {
      memo.set(worktreeId, { listed, inputs: null, shown: null })
      continue
    }
    const inputs = viewInputs(state, worktreeId, publication)
    const build = () => windowWorkspaceView(state, worktreeId, publication, ambiguousTerminalTabIds)
    let shown: { view: WindowWorkspaceView; json: string }
    if (inputs && previous?.shown && previous.inputs && sameSources(previous.inputs, inputs)) {
      shown = previous.shown
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        verifyMemoizedView(worktreeId, shown.json, build)
      }
    } else {
      const view = build()
      shown = { view, json: JSON.stringify(view) }
    }
    memo.set(worktreeId, { listed, inputs, shown })
    sent.set(worktreeId, shown.json)
    if (graphState.publishedWindowViews.get(worktreeId) !== shown.json) {
      views[worktreeId] = shown.view
    }
  }
  viewMemo = { ownerSources, byWorkspace: memo }
  return { views, sent, sources }
}

export type WindowViewReport = {
  views: Record<string, WindowWorkspaceView>
  sent: Map<string, string>
  sources: readonly unknown[]
}

/** Main took the report: later ones send only what changes from it. */
export function commitWindowViewReport(report: WindowViewReport | null): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  if (report) {
    graphState.publishedWindowViews = report.sent
    graphState.windowViewSources = report.sources
  }
}
