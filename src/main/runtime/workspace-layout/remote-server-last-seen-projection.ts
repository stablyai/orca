// Projects a pure-client paired server's saved last-seen PublishedWorkspaceLayout records into a
// display-only WorkspaceSessionState matching offline relaunch without triggering handover write-backs.

import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/topo-profiles/constants'
import {
  FACT_SESSION_FIELDS,
  VIEW_SESSION_FIELDS,
  type CarriedSessionFields,
  type DesktopLayoutView,
  type LayoutContentFacts
} from '../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { saveWorkspaceLayout } from '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { pickStoredFields } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import { withoutHiddenBrowserTabs } from '../../../shared/workspace-layout/published-layout/hidden-browser-tabs'
import {
  filterUnknownServerTabKinds,
  serverLayoutForDesktop
} from '../../../shared/workspace-layout/published-layout/server-layout-ids'
import { workspaceLayoutFromPublished } from '../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayout } from '../../../shared/workspace-layout/workspace-layout-model'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { fileBaseName } from '../files/file-paths'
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
  const activeTabTypeByWorktree: WorkspaceSessionState['activeTabTypeByWorktree'] = {}
  let incomplete = false

  for (const [key, rawLayout] of Object.entries(serverWorkspaces)) {
    try {
      const stripped = stripLivePaneBindings(rawLayout)
      const { layout: knownRaw, droppedKinds } = filterUnknownServerTabKinds(stripped)
      if (droppedKinds.length > 0) {
        incomplete = true
        for (const kind of droppedKinds) {
          const warnKey = `${environmentId}\0${key}\0${kind}`
          if (!warnedUnknownTabKinds.has(warnKey)) {
            warnedUnknownTabKinds.add(warnKey)
            console.warn(
              `[last-seen] dropping unknown tab kind "${kind}" from ${environmentId} workspace ${key}`
            )
          }
        }
      }
      const backedRaw = withoutUnbackedDesktopOnlyTabs(knownRaw, desktopOverlay)
      const layout = serverLayoutForDesktop(backedRaw, environmentId, () => false)
      const workspaceLayout = workspaceLayoutFromPublished(layout)
      const wsTerminalRows: LayoutContentFacts['terminalRows'] = {}
      const labels: Record<string, string> = {}
      for (const tab of layout.tabs) {
        if (tab.kind === 'terminal') {
          const liveTitle = tab.terminal?.panes.find((p) => p.liveTitle?.trim())?.liveTitle?.trim()
          const title =
            tab.customTitle?.trim() ||
            tab.quickCommandLabel?.trim() ||
            tab.generatedTitle?.trim() ||
            liveTitle ||
            tab.terminal?.defaultTitle?.trim() ||
            'Terminal'
          wsTerminalRows[tab.entityId] = { title, generation: 0 }
        } else if (tab.kind === 'browser') {
          const record = layout.browserTabs.find((b) => b.id === tab.entityId)
          labels[tab.id] = tab.customTitle?.trim() || record?.label?.trim() || 'Browser'
        } else if (tab.kind === 'editor' || tab.kind === 'diff') {
          const file =
            tab.editorView?.file ??
            layout.editorFiles.find(
              (f) => f.filePath === tab.entityId || tab.entityId.endsWith(`:${f.filePath}`)
            )
          const path = file?.relativePath || file?.filePath
          labels[tab.id] = tab.customTitle?.trim() || (path ? fileBaseName(path) : 'Editor')
        }
      }
      const knownTabIds = new Set(layout.tabs.map((tab) => tab.id))
      const wsGroups: DesktopLayoutView['groups'][string] = {}
      for (const group of layout.groups) {
        const firstTabId = group.tabIds.find((id) => knownTabIds.has(id)) ?? null
        wsGroups[group.id] = {
          activeTabId: firstTabId,
          recentTabIds: firstTabId ? [firstTabId] : []
        }
      }
      const firstGroup = layout.groups[0]
      const firstTabId =
        firstGroup?.tabIds.find((id) => knownTabIds.has(id)) ?? layout.tabs[0]?.id ?? null
      const firstTab = layout.tabs.find((t) => t.id === firstTabId)

      workspaces[key] = workspaceLayout
      Object.assign(terminalRows, wsTerminalRows)
      if (Object.keys(labels).length > 0) {
        tabLabels[key] = labels
      }
      if (Object.keys(wsGroups).length > 0) {
        groupsView[key] = wsGroups
      }
      if (firstGroup) {
        activeGroupIdByWorktree[key] = firstGroup.id
      }
      if (firstTab) {
        activeTabIdByWorktree[key] = firstTab.kind === 'terminal' ? firstTab.entityId : firstTab.id
        activeTabTypeByWorktree[key] =
          firstTab.kind === 'browser'
            ? 'browser'
            : firstTab.kind === 'terminal'
              ? 'terminal'
              : 'editor'
      }
    } catch (error) {
      incomplete = true
      const warnKey = `${environmentId}\0${key}`
      if (!warnedUnprojectableWorkspaces.has(warnKey)) {
        warnedUnprojectableWorkspaces.add(warnKey)
        console.warn(
          `[last-seen] skipping unprojectable workspace ${key} for ${environmentId}:`,
          error
        )
      }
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

  // Mark every display-only editor and server-owned browser entry as server-mirrored so handover never
  // writes them back, while preserving desktop-local unsaved editor drafts and local webview pages.
  const baseOpenFiles: NonNullable<WorkspaceSessionState['openFilesByWorktree']> = {}
  for (const [wsKey, files] of Object.entries(saved.openFilesByWorktree ?? {})) {
    baseOpenFiles[wsKey] = files.map((file) => ({
      ...file,
      mirroredFromRuntimeSession: true
    }))
  }
  const browserPagesByWorkspace: NonNullable<WorkspaceSessionState['browserPagesByWorkspace']> = {
    ...saved.browserPagesByWorkspace
  }
  const browserTabsByWorktree: NonNullable<WorkspaceSessionState['browserTabsByWorktree']> = {}
  for (const [wsKey, browserTabs] of Object.entries(saved.browserTabsByWorktree ?? {})) {
    browserTabsByWorktree[wsKey] = browserTabs.map((tab) => {
      const ownerEnv = tab.clientHost?.desktopOnly === true ? null : environmentId
      const existing = browserPagesByWorkspace[tab.id]
      if (existing && existing.length > 0) {
        browserPagesByWorkspace[tab.id] = existing.map((page) => ({
          ...page,
          browserRuntimeEnvironmentId: ownerEnv
        }))
      } else {
        const pageIds = tab.pageIds && tab.pageIds.length > 0 ? tab.pageIds : [`${tab.id}:page`]
        browserPagesByWorkspace[tab.id] = pageIds.map((pageId) => ({
          id: pageId,
          workspaceId: tab.id,
          worktreeId: wsKey,
          url: tab.url || 'about:blank',
          title: tab.title || tab.label || 'Browser',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: tab.createdAt,
          browserRuntimeEnvironmentId: ownerEnv
        }))
      }
      return tab
    })
  }
  const base: WorkspaceSessionState = {
    ...saved,
    openFilesByWorktree: baseOpenFiles,
    browserTabsByWorktree,
    browserPagesByWorkspace
  }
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
