// Projects a pure-client paired server's saved last-seen PublishedWorkspaceLayout records into a
// display-only WorkspaceSessionState matching offline relaunch without triggering handover write-backs.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { editorTabFile } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import {
  FACT_SESSION_FIELDS,
  VIEW_SESSION_FIELDS,
  type CarriedSessionFields,
  type DesktopLayoutView,
  type LayoutContentFacts
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import { pickStoredFields } from '#shared/workspace-layout/persistence/stored-record-fields'
import { withoutHiddenBrowserTabs } from '#shared/workspace-layout/published-layout/hidden-browser-tabs'
import {
  filterUnknownServerTabKinds,
  serverLayoutForDesktop
} from '#shared/workspace-layout/published-layout/server-layout-ids'
import { workspaceLayoutFromPublished } from '#shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayout } from '#shared/workspace-layout/workspace-layout-model'
import type { PureClientDesktopOverlay } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { fileBaseName } from '../files/file-paths'
import { lastSeenTabSelection } from './last-seen-tab-selection'
import { mergeDesktopOverlayIntoSession } from './remote-server-desktop-overlay-merge'

export { mergeDesktopOverlayIntoSession }

export type LastSeenProjectionResult = {
  readonly session: WorkspaceSessionState
  /** True when any unknown-kind tab was dropped or a workspace failed to project. */
  readonly incomplete: boolean
}

const warnedUnknownTabKinds = new Set<string>()
const warnedUnprojectableWorkspaces = new Set<string>()

const NOTHING_CARRIED: CarriedSessionFields = {
  unownedTerminalLayouts: {},
  unplacedSleepingRecords: {},
  unplacedIncarnations: {},
  unplacedClosedTabs: {}
}

/** Remove server-local/transient pane bindings while keeping a live pane's terminalHandle for offline reattach. */
export function stripLivePaneBindings(layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout {
  let changed = false
  const tabs = layout.tabs.map((tab) => {
    if (!tab?.terminal) {
      return tab
    }
    let panesChanged = false
    const panes = tab.terminal.panes.map((pane) => {
      const keepHandle = pane.status === undefined && Boolean(pane.terminalHandle)
      if (
        pane.ptyId === undefined &&
        pane.ptyGeneration === undefined &&
        pane.status === undefined &&
        pane.statusReason === undefined &&
        pane.exitCode === undefined &&
        pane.resumeOutcome === undefined &&
        pane.launchStatus === undefined &&
        (pane.terminalHandle === undefined || keepHandle)
      ) {
        return pane
      }
      panesChanged = true
      const {
        ptyId: _ptyId,
        ptyGeneration: _ptyGeneration,
        terminalHandle,
        status: _status,
        statusReason: _statusReason,
        exitCode: _exitCode,
        resumeOutcome: _resumeOutcome,
        launchStatus: _launchStatus,
        ...rest
      } = pane
      return keepHandle ? { ...rest, terminalHandle } : rest
    })
    if (!panesChanged) {
      return tab
    }
    changed = true
    return { ...tab, terminal: { ...tab.terminal, panes } }
  })
  return changed ? { ...layout, tabs } : layout
}

/** Drop desktop-only placements with no local overlay or frame pages so relaunch never invents blank tabs. */
function withoutUnbackedDesktopOnlyTabs(
  layout: PublishedWorkspaceLayout,
  desktopOverlay: PureClientDesktopOverlay | null | undefined
): PublishedWorkspaceLayout {
  let hidden: Set<string> | null = null
  for (const tab of layout.browserTabs) {
    if (
      tab.clientHost?.desktopOnly &&
      !desktopOverlay?.browserPagesByWorkspace?.[tab.id]?.length &&
      !layout.browserTabStates?.[tab.id] &&
      !layout.browserPagesByWorkspace?.[tab.id]?.length
    ) {
      hidden ??= new Set()
      hidden.add(tab.id)
    }
  }
  return hidden ? withoutHiddenBrowserTabs(layout, hidden) : layout
}

function warnOnce(warned: Set<string>, key: string, ...message: unknown[]): void {
  if (!warned.has(key)) {
    warned.add(key)
    console.warn(...message)
  }
}

type PublishedTab = PublishedWorkspaceLayout['tabs'][number]

function terminalTabTitle(tab: PublishedTab): string {
  const liveTitle = tab.terminal?.panes.find((p) => p.liveTitle?.trim())?.liveTitle?.trim()
  return (
    tab.customTitle?.trim() ||
    tab.quickCommandLabel?.trim() ||
    tab.generatedTitle?.trim() ||
    liveTitle ||
    tab.terminal?.defaultTitle?.trim() ||
    'Terminal'
  )
}

/** A browser or editor tab's label; null for a tab that carries none. */
function contentTabLabel(layout: PublishedWorkspaceLayout, tab: PublishedTab): string | null {
  if (tab.kind === 'browser') {
    const record = layout.browserTabs.find((b) => b.id === tab.entityId)
    return tab.customTitle?.trim() || record?.label?.trim() || 'Browser'
  }
  if (tab.kind === 'editor' || tab.kind === 'diff') {
    const file = tab.editorView?.file ?? editorTabFile(layout, tab.entityId)
    const path = file?.relativePath || file?.filePath
    return tab.customTitle?.trim() || (path ? fileBaseName(path) : 'Editor')
  }
  return null
}

type BrowserPages = NonNullable<WorkspaceSessionState['browserPagesByWorkspace']>
type BrowserTab = NonNullable<WorkspaceSessionState['browserTabsByWorktree']>[string][number]

/** A browser tab's saved pages under their owner, or blank ones when the server sent none. */
function ownedBrowserPages(
  tab: BrowserTab,
  worktreeId: string,
  environmentId: string,
  saved: BrowserPages[string] | undefined
): BrowserPages[string] {
  const browserRuntimeEnvironmentId = tab.clientHost?.desktopOnly === true ? null : environmentId
  if (saved && saved.length > 0) {
    return saved.map((page) => ({ ...page, browserRuntimeEnvironmentId }))
  }
  const pageIds = tab.pageIds && tab.pageIds.length > 0 ? tab.pageIds : [`${tab.id}:page`]
  return pageIds.map((pageId) => ({
    id: pageId,
    workspaceId: tab.id,
    worktreeId,
    url: tab.url || 'about:blank',
    title: tab.title || tab.label || 'Browser',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: tab.createdAt,
    browserRuntimeEnvironmentId
  }))
}

/** Mark every display-only editor and server-owned browser entry as server-mirrored so handover never
 *  writes them back, while preserving desktop-local unsaved editor drafts and local webview pages. */
function asServerMirror(
  saved: WorkspaceSessionState,
  environmentId: string
): WorkspaceSessionState {
  const openFilesByWorktree: NonNullable<WorkspaceSessionState['openFilesByWorktree']> = {}
  for (const [worktreeId, files] of Object.entries(saved.openFilesByWorktree ?? {})) {
    openFilesByWorktree[worktreeId] = files.map((file) => ({
      ...file,
      mirroredFromRuntimeSession: true
    }))
  }
  const browserPagesByWorkspace: BrowserPages = { ...saved.browserPagesByWorkspace }
  const browserTabsByWorktree: NonNullable<WorkspaceSessionState['browserTabsByWorktree']> = {}
  for (const [worktreeId, tabs] of Object.entries(saved.browserTabsByWorktree ?? {})) {
    browserTabsByWorktree[worktreeId] = [...tabs]
    for (const tab of tabs) {
      browserPagesByWorkspace[tab.id] = ownedBrowserPages(
        tab,
        worktreeId,
        environmentId,
        browserPagesByWorkspace[tab.id]
      )
    }
  }
  return { ...saved, openFilesByWorktree, browserTabsByWorktree, browserPagesByWorkspace }
}

/** Build a read-only display WorkspaceSessionState from a pure-client server's last-seen layouts. */
export function projectLastSeenWorkspaceSessionResult(
  environmentId: string,
  serverWorkspaces: Readonly<Record<string, PublishedWorkspaceLayout>>,
  desktopOverlay?: PureClientDesktopOverlay | null
): LastSeenProjectionResult {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const workspaces: Record<string, WorkspaceLayout> = {}
  const terminalRows: LayoutContentFacts['terminalRows'] = {}
  const tabLabels: LayoutContentFacts['tabLabels'] = {}
  const groupsView: DesktopLayoutView['groups'] = {}
  const activeTabIdByWorktree: Record<string, string | null> = {}
  const activeGroupIdByWorktree: Record<string, string> = {}
  const activeFileIdByWorktree: Record<string, string | null> = {}
  const activeBrowserTabIdByWorktree: Record<string, string | null> = {}
  const activeTabTypeByWorktree: WorkspaceSessionState['activeTabTypeByWorktree'] = {}
  let incomplete = false

  for (const [key, rawLayout] of Object.entries(serverWorkspaces)) {
    // Every host shares this id for its local floating workspace, which must stay local-only.
    if (key === FLOATING_TERMINAL_WORKTREE_ID) {
      continue
    }
    try {
      const stripped = stripLivePaneBindings(rawLayout)
      const { layout: knownRaw, droppedKinds } = filterUnknownServerTabKinds(stripped)
      if (droppedKinds.length > 0) {
        incomplete = true
        for (const kind of droppedKinds) {
          warnOnce(
            warnedUnknownTabKinds,
            `${environmentId}\0${key}\0${kind}`,
            `[last-seen] dropping unknown tab kind "${kind}" from ${environmentId} workspace ${key}`
          )
        }
      }
      const backedRaw = withoutUnbackedDesktopOnlyTabs(knownRaw, desktopOverlay)
      const layout = serverLayoutForDesktop(backedRaw, environmentId, () => false)
      const workspaceLayout = workspaceLayoutFromPublished(layout)
      const wsTerminalRows: LayoutContentFacts['terminalRows'] = {}
      const labels: Record<string, string> = {}
      for (const tab of layout.tabs) {
        if (tab.kind === 'terminal') {
          wsTerminalRows[tab.entityId] = { title: terminalTabTitle(tab), generation: 0 }
          continue
        }
        const label = contentTabLabel(layout, tab)
        if (label !== null) {
          labels[tab.id] = label
        }
      }
      const { groups, activeGroupId, shown } = lastSeenTabSelection(
        layout,
        desktopOverlay?.tabSelectionByWorktree?.[key]
      )

      workspaces[key] = workspaceLayout
      Object.assign(terminalRows, wsTerminalRows)
      if (Object.keys(labels).length > 0) {
        tabLabels[key] = labels
      }
      if (Object.keys(groups).length > 0) {
        groupsView[key] = groups
      }
      if (activeGroupId) {
        activeGroupIdByWorktree[key] = activeGroupId
      }
      if (shown) {
        activeTabIdByWorktree[key] = shown.tabId
        activeTabTypeByWorktree[key] = shown.type
        activeFileIdByWorktree[key] = shown.fileId ?? null
        activeBrowserTabIdByWorktree[key] = shown.browserTabId ?? null
      }
    } catch (error) {
      incomplete = true
      warnOnce(
        warnedUnprojectableWorkspaces,
        `${environmentId}\0${key}`,
        `[last-seen] skipping unprojectable workspace ${key} for ${environmentId}:`,
        error
      )
    }
  }

  const defaults = getDefaultWorkspaceSession()
  const desktopView: DesktopLayoutView = {
    ...pickStoredFields(defaults, VIEW_SESSION_FIELDS),
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    activeTabIdByWorktree,
    activeGroupIdByWorktree,
    activeTabTypeByWorktree,
    activeFileIdByWorktree,
    activeBrowserTabIdByWorktree,
    groups: groupsView,
    lastFocusedAt: {},
    panes: {},
    editorDrafts: {}
  }
  const facts: LayoutContentFacts = {
    ...pickStoredFields(defaults, FACT_SESSION_FIELDS),
    tabLabels,
    terminalRows,
    scrollback: {},
    browserTabs: {}
  }
  const saved = saveWorkspaceLayout(
    {
      layout: {
        hostId,
        workspaces,
        records: {},
        legacy: {
          terminalRowOwners: Object.fromEntries(Object.keys(workspaces).map((key) => [key, true]))
        }
      },
      desktopView,
      facts,
      carried: NOTHING_CARRIED
    },
    { keepEmptyGroups: true }
  )

  const base = asServerMirror(saved, environmentId)
  return {
    session: desktopOverlay
      ? mergeDesktopOverlayIntoSession(environmentId, base, desktopOverlay)
      : base,
    incomplete
  }
}

/** Build a read-only display WorkspaceSessionState from a pure-client server's last-seen layouts. */
export function projectLastSeenWorkspaceSession(
  environmentId: string,
  serverWorkspaces: Readonly<Record<string, PublishedWorkspaceLayout>>,
  desktopOverlay?: PureClientDesktopOverlay | null
): WorkspaceSessionState {
  return projectLastSeenWorkspaceSessionResult(environmentId, serverWorkspaces, desktopOverlay)
    .session
}
