// Build main-owned frame slices through Serializer/restore builders; global selection stays window-owned, remote server workspaces mirror-owned. Sleeping/closed records, default marks and startup reattach remain outside frames.

import { pendingShownTabId } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { LOCAL_EXECUTION_HOST_ID, parseExecutionHostId } from '#shared/execution-host/execution-host'
import type {
  CarriedSessionFields,
  DesktopLayoutView,
  LayoutContentFacts
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { workspaceLayoutModelFromPublished } from '#shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { projectHydratedBrowserSession } from '../../slices/browser/hydration/browser-hydration-state'
import { buildHydratedEditorSessionState } from '../../slices/editor/hydration/hydrated-editor-session-state'
import { editorPlacementIndex } from '../../slices/editor/tabs/workspace-editor-files'
import { migrateHydratedEditorTabsAndGroups } from '../../slices/editor/file-ids/hydrated-editor-file-ids'
import { buildHydratedTabState } from '../../slices/tabs/tabs-hydration'
import { buildByIdIndex } from '#shared/collections/first-row-by-id-index'
import { restoreActiveTabIdByWorktree } from '../../terminals/hydration/workspace-terminal-active-tabs'
import { buildWorkspaceTerminalLayoutPlan } from '../../terminals/hydration/workspace-terminal-layout-plan'
import { buildWorkspaceTerminalRowPlan } from '../../terminals/hydration/workspace-terminal-row-plan'
import { withFrameBrowserHydration } from './frame-browser-hydration'
import {
  frameEditorFileKey,
  framedViewFiles,
  withEditorTabLabels,
  withFrameEditorDrafts,
  withFramedViewFiles
} from './frame-slice-editor-views'
import {
  focusRetitles,
  liveTitlesByTabId,
  withLiveTitles,
  type FocusOf
} from './frame-slice-live-titles'
import type { AppState } from '../../types'
import type { WorkspaceLayoutCache } from '../workspace-layout-cache'

export type LayoutFrameSliceInput = {
  /** Workspace key → its layout as the last frame published it. */
  layouts: WorkspaceLayoutCache
  facts: LayoutContentFacts
  view: DesktopLayoutView
}

export type LayoutFrameSlices = Pick<
  AppState,
  | 'tabsByWorktree'
  | 'terminalLayoutsByTabId'
  | 'activeTabIdByWorktree'
  | 'unifiedTabsByWorktree'
  | 'groupsByWorktree'
  | 'activeGroupIdByWorktree'
  | 'layoutByWorktree'
  | 'openFiles'
  | 'editorDrafts'
  | 'strandedEditorDrafts'
  | 'markdownFrontmatterVisible'
  | 'activeFileIdByWorktree'
  | 'browserTabsByWorktree'
  | 'browserPagesByWorkspace'
  | 'browserAnnotationsByPageId'
  | 'remoteBrowserPageHandlesByPageId'
  | 'activeBrowserTabIdByWorktree'
  | 'activeTabTypeByWorktree'
>

const NOTHING_CARRIED: CarriedSessionFields = {
  unownedTerminalLayouts: {},
  unplacedSleepingRecords: {},
  unplacedIncarnations: {},
  unplacedClosedTabs: {}
}

/** Each tab-bar entry names the host its frame names, which the frame alone knows per tab. */
function stampExecutionHosts(
  unifiedTabs: NonNullable<WorkspaceSessionState['unifiedTabs']>,
  layouts: Readonly<Record<string, PublishedWorkspaceLayout>>
): NonNullable<WorkspaceSessionState['unifiedTabs']> {
  return Object.fromEntries(
    Object.entries(unifiedTabs).map(([key, entries]) => {
      const hostByTabId = new Map(layouts[key]?.tabs.map((tab) => [tab.id, tab.executionHostId]))
      return [
        key,
        entries.map((entry) => ({
          ...entry,
          executionHostId: hostByTabId.get(entry.id) ?? entry.executionHostId
        }))
      ]
    })
  )
}

/** Each tab a paired server's frame draws knows it came from there. */
function markServerTabs(
  tabsByWorktree: AppState['unifiedTabsByWorktree']
): AppState['unifiedTabsByWorktree'] {
  return Object.fromEntries(
    Object.entries(tabsByWorktree).map(([key, tabs]) => [
      key,
      tabs.map((tab) =>
        parseExecutionHostId(tab.executionHostId)?.kind === 'runtime'
          ? { ...tab, serverEntityId: tab.entityId }
          : tab
      )
    ])
  )
}

/** A group shows the view's tab, else the one it is opening (it may have replaced the view's
 *  preview), else its most recently active surviving tab, else its first. */
function withShownTabs(
  groupsByWorktree: AppState['groupsByWorktree']
): AppState['groupsByWorktree'] {
  return Object.fromEntries(
    Object.entries(groupsByWorktree).map(([key, groups]) => [
      key,
      groups.map((group) => {
        if (group.activeTabId !== null || group.tabOrder.length === 0) {
          return group
        }
        const recent = group.recentTabIds ?? []
        const activeTabId = pendingShownTabId(group.tabOrder) ?? recent.at(-1) ?? group.tabOrder[0]!
        const recentTabIds =
          recent.at(-1) === activeTabId
            ? recent
            : [...recent.filter((id) => id !== activeTabId), activeTabId]
        return { ...group, activeTabId, recentTabIds }
      })
    ])
  )
}

/** A tab shows the live title of the pane its drawn layout focuses. Focus resolves after titles
 *  (closing or unbinding the focused pane moves it), so a moved focus that shows another title
 *  builds once more with it. */
export function buildLayoutFrameSlices(input: LayoutFrameSliceInput): LayoutFrameSlices {
  const viewFocus: FocusOf = (tabId) => input.view.panes[tabId]?.activeLeafId
  const slices = buildLayoutFrameSlicesTitledBy(input, viewFocus)
  const layouts = slices.terminalLayoutsByTabId
  const drawnFocus: FocusOf = (tabId) =>
    Object.hasOwn(layouts, tabId) ? layouts[tabId]!.activeLeafId : viewFocus(tabId)
  return focusRetitles(input.layouts, viewFocus, drawnFocus)
    ? buildLayoutFrameSlicesTitledBy(input, drawnFocus)
    : slices
}

function buildLayoutFrameSlicesTitledBy(
  { layouts, facts, view }: LayoutFrameSliceInput,
  focusOf: FocusOf
): LayoutFrameSlices {
  const liveTitles = liveTitlesByTabId(layouts, focusOf)
  const saved = saveWorkspaceLayout(
    {
      layout: workspaceLayoutModelFromPublished(LOCAL_EXECUTION_HOST_ID, layouts),
      desktopView: withFrameEditorDrafts(view, layouts),
      facts: withFrameBrowserHydration(
        withEditorTabLabels(withLiveTitles(facts, liveTitles), layouts),
        layouts
      ),
      carried: NOTHING_CARRIED
    },
    // Main's empty split groups are drawn until their first tab.
    { keepEmptyGroups: true }
  )
  const session = { ...saved, unifiedTabs: stampExecutionHosts(saved.unifiedTabs ?? {}, layouts) }
  // The frames are the catalog: main publishes only workspaces it holds.
  const workspaceKeys = new Set(Object.keys(layouts))

  // Restore resets agent titles because a prior session's agents have exited; a live one has not.
  const rows = buildWorkspaceTerminalRowPlan(session, workspaceKeys, {
    liveTitleTabIds: liveTitles
  })
  const terminalLayoutsByTabId = buildWorkspaceTerminalLayoutPlan({
    ownershipTransfersByTabId: new Map(),
    ownershipTransferTabIds: new Set(),
    publishedLayouts: layouts,
    releasedPtyIdsByTabId: rows.releasedPtyIdsByTabId,
    session,
    tabById: buildByIdIndex(Object.values(rows.tabsByWorktree).flat()),
    validTabIds: rows.validTabIds
  })
  const activeTabIdByWorktree = restoreActiveTabIdByWorktree({
    session,
    validWorktreeIds: workspaceKeys,
    validTabIds: rows.validTabIds,
    canonicalTabIdBySubsumedTabId: rows.canonicalTabIdBySubsumedTabId,
    tabsByWorktree: rows.tabsByWorktree,
    // Only a session saved before the per-workspace map reads these.
    activeWorktreeId:
      view.activeWorktreeId && workspaceKeys.has(view.activeWorktreeId)
        ? view.activeWorktreeId
        : null,
    activeTabId:
      view.activeTabId && rows.validTabIds.has(view.activeTabId) ? view.activeTabId : null
  })

  const framed = framedViewFiles(layouts, facts.tabLabels)
  const viewEntities = new Set([...framed.values()].map(({ file }) => file.id))
  const placementIndex = editorPlacementIndex(session.unifiedTabs ?? {})
  // A diff, conflict or check tab is drawn from its view: every window open sends one.
  const tabs = buildHydratedTabState(
    session,
    workspaceKeys,
    (worktreeId, fileId) =>
      framed.has(frameEditorFileKey(worktreeId, fileId)) ||
      (viewEntities.has(fileId) &&
        (placementIndex.workspacesByEntityId.get(fileId)?.has(worktreeId) ?? false)),
    undefined,
    true
  )
  const editor = buildHydratedEditorSessionState(session, workspaceKeys, null)
  const openFiles = withFramedViewFiles(editor.state.openFiles, framed)
  const browser = projectHydratedBrowserSession(
    {
      activeWorktreeId: null,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: editor.state.activeTabTypeByWorktree,
      openFiles,
      tabsByWorktree: rows.tabsByWorktree
    },
    session,
    workspaceKeys,
    // A frame redraws the window's own selection: one it never made stays none.
    { unchosenStaysUnset: true }
  )
  let browserAnnotationsByPageId = browser.browserAnnotationsByPageId
  for (const layout of Object.values(layouts)) {
    if (!layout.browserAnnotationsByPageId) {
      continue
    }
    for (const [pageId, notes] of Object.entries(layout.browserAnnotationsByPageId)) {
      if (notes.length > 0 && !browserAnnotationsByPageId[pageId]?.length) {
        if (browserAnnotationsByPageId === browser.browserAnnotationsByPageId) {
          browserAnnotationsByPageId = { ...browser.browserAnnotationsByPageId }
        }
        browserAnnotationsByPageId[pageId] = [...notes]
      }
    }
  }
  const editorTabs = {
    ...tabs,
    ...migrateHydratedEditorTabsAndGroups(tabs, editor.editorFileIdMigrationsByWorktree)
  }
  return {
    tabsByWorktree: rows.tabsByWorktree,
    terminalLayoutsByTabId,
    activeTabIdByWorktree,
    ...editorTabs,
    unifiedTabsByWorktree: markServerTabs(editorTabs.unifiedTabsByWorktree),
    groupsByWorktree: withShownTabs(editorTabs.groupsByWorktree),
    openFiles,
    editorDrafts: editor.state.editorDrafts,
    strandedEditorDrafts: editor.state.strandedEditorDrafts,
    markdownFrontmatterVisible: editor.state.markdownFrontmatterVisible,
    activeFileIdByWorktree: editor.state.activeFileIdByWorktree,
    browserTabsByWorktree: browser.browserTabsByWorktree,
    browserPagesByWorkspace: browser.browserPagesByWorkspace,
    browserAnnotationsByPageId,
    remoteBrowserPageHandlesByPageId: browser.remoteBrowserPageHandlesByPageId,
    activeBrowserTabIdByWorktree: browser.activeBrowserTabIdByWorktree,
    activeTabTypeByWorktree: browser.activeTabTypeByWorktree
  }
}
