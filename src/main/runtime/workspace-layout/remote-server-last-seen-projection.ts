// Projects a pure-client paired server's saved last-seen PublishedWorkspaceLayout records into a
// display-only WorkspaceSessionState matching offline relaunch without triggering handover write-backs.

import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import {
  FACT_SESSION_FIELDS,
  VIEW_SESSION_FIELDS,
  type CarriedSessionFields,
  type DesktopLayoutView,
  type LayoutContentFacts
} from '../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { saveWorkspaceLayout } from '../../../shared/workspace-layout/persistence/workspace-layout-save'
import { pickStoredFields } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import { serverLayoutForDesktop } from '../../../shared/workspace-layout/published-layout/server-layout-ids'
import { workspaceLayoutModelFromPublished } from '../../../shared/workspace-layout/published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

const NOTHING_CARRIED: CarriedSessionFields = {
  unownedTerminalLayouts: {},
  unplacedSleepingRecords: {},
  unplacedIncarnations: {},
  unplacedClosedTabs: {}
}

/** Remove live terminal handles and transient start state so offline copies stay strictly display-only (M3). */
export function stripLivePaneBindings(layout: PublishedWorkspaceLayout): PublishedWorkspaceLayout {
  let changed = false
  const tabs = layout.tabs.map((tab) => {
    if (!tab.terminal) {
      return tab
    }
    let panesChanged = false
    const panes = tab.terminal.panes.map((pane) => {
      if (
        pane.ptyId === undefined &&
        pane.ptyGeneration === undefined &&
        pane.terminalHandle === undefined &&
        pane.status === undefined &&
        pane.statusReason === undefined
      ) {
        return pane
      }
      panesChanged = true
      const {
        ptyId: _ptyId,
        ptyGeneration: _ptyGeneration,
        terminalHandle: _terminalHandle,
        status: _status,
        statusReason: _statusReason,
        ...rest
      } = pane
      return rest
    })
    if (!panesChanged) {
      return tab
    }
    changed = true
    return { ...tab, terminal: { ...tab.terminal, panes } }
  })
  return changed ? { ...layout, tabs } : layout
}

function fileBaseName(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/').replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return index !== -1 ? normalized.slice(index + 1) : normalized
}

function mergeDirtyEditorFiles(
  base: NonNullable<WorkspaceSessionState['openFilesByWorktree']>,
  environmentId: string,
  overlayDrafts?: PureClientDesktopOverlay['openFilesWithDrafts']
): NonNullable<WorkspaceSessionState['openFilesByWorktree']> {
  const entries = Object.entries(overlayDrafts ?? {})
  if (entries.length === 0) {
    return base
  }
  const merged: NonNullable<WorkspaceSessionState['openFilesByWorktree']> = Object.fromEntries(
    Object.entries(base).map(([wsKey, files]) => [wsKey, files.map((file) => ({ ...file }))])
  )
  for (const [wsKey, files] of entries) {
    for (const file of files) {
      if (file.dirtyDraftContent === undefined) {
        continue
      }
      const bucket = (merged[wsKey] ??= [])
      const idx = bucket.findIndex((candidate) => candidate.filePath === file.filePath)
      if (idx !== -1) {
        bucket[idx] = {
          ...bucket[idx]!,
          runtimeEnvironmentId: environmentId,
          dirtyDraftContent: file.dirtyDraftContent,
          ...(file.lastKnownDiskSignature
            ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
            : {})
        }
      } else {
        bucket.push({ ...file, runtimeEnvironmentId: environmentId })
      }
    }
  }
  return merged
}

/** Merge desktop-only unsaved editor drafts and local webview pages onto a session copy (R4-1). */
export function mergeDesktopOverlayIntoSession(
  environmentId: string,
  base: WorkspaceSessionState,
  desktopOverlay: PureClientDesktopOverlay
): WorkspaceSessionState {
  const openFilesByWorktree = mergeDirtyEditorFiles(
    base.openFilesByWorktree ?? {},
    environmentId,
    desktopOverlay.openFilesWithDrafts
  )
  const browserPagesByWorkspace: NonNullable<WorkspaceSessionState['browserPagesByWorkspace']> = {
    ...base.browserPagesByWorkspace
  }
  const browserTabsByWorktree: NonNullable<WorkspaceSessionState['browserTabsByWorktree']> = {}
  for (const [wsKey, browserTabs] of Object.entries(base.browserTabsByWorktree ?? {})) {
    browserTabsByWorktree[wsKey] = browserTabs.map((tab) => {
      const overlayPages = desktopOverlay.browserPagesByWorkspace?.[tab.id]
      if (!overlayPages || overlayPages.length === 0) {
        return tab
      }
      browserPagesByWorkspace[tab.id] = overlayPages.map((page) => ({
        ...page,
        browserRuntimeEnvironmentId: null
      }))
      const active = overlayPages.find((p) => p.id === tab.activePageId) ?? overlayPages[0]!
      const meta = desktopOverlay.browserTabMetaByWorkspace?.[tab.id]
      return {
        ...tab,
        url: active.url || tab.url,
        title: active.title || tab.title,
        activePageId: active.id,
        pageIds: overlayPages.map((page) => page.id),
        ...(meta?.sessionProfileId !== undefined
          ? { sessionProfileId: meta.sessionProfileId }
          : {}),
        ...(meta?.sessionPartition !== undefined ? { sessionPartition: meta.sessionPartition } : {})
      }
    })
  }
  return { ...base, openFilesByWorktree, browserTabsByWorktree, browserPagesByWorkspace }
}

/** Build a read-only display WorkspaceSessionState from a pure-client server's last-seen layouts. */
export function projectLastSeenWorkspaceSession(
  environmentId: string,
  serverWorkspaces: Readonly<Record<string, PublishedWorkspaceLayout>>,
  desktopOverlay?: PureClientDesktopOverlay | null
): WorkspaceSessionState {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const desktopLayouts: Record<string, PublishedWorkspaceLayout> = {}
  const terminalRows: LayoutContentFacts['terminalRows'] = {}
  const tabLabels: LayoutContentFacts['tabLabels'] = {}
  const groupsView: DesktopLayoutView['groups'] = {}
  const activeTabIdByWorktree: Record<string, string | null> = {}
  const activeGroupIdByWorktree: Record<string, string> = {}
  const activeTabTypeByWorktree: WorkspaceSessionState['activeTabTypeByWorktree'] = {}

  for (const [key, rawLayout] of Object.entries(serverWorkspaces)) {
    const layout = serverLayoutForDesktop(
      stripLivePaneBindings(rawLayout),
      environmentId,
      () => null,
      () => false,
      false
    )
    desktopLayouts[key] = layout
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
        terminalRows[tab.entityId] = { title, generation: 0 }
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
    if (Object.keys(labels).length > 0) {
      tabLabels[key] = labels
    }
    const wsGroups: DesktopLayoutView['groups'][string] = {}
    for (const group of layout.groups) {
      const firstTabId = group.tabIds[0] ?? null
      wsGroups[group.id] = {
        activeTabId: firstTabId,
        recentTabIds: firstTabId ? [firstTabId] : []
      }
    }
    if (Object.keys(wsGroups).length > 0) {
      groupsView[key] = wsGroups
    }
    const firstGroup = layout.groups[0]
    const firstTabId = firstGroup?.tabIds[0] ?? layout.tabs[0]?.id ?? null
    const firstTab = layout.tabs.find((t) => t.id === firstTabId)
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
      layout: workspaceLayoutModelFromPublished(hostId, desktopLayouts),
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
  return desktopOverlay ? mergeDesktopOverlayIntoSession(environmentId, base, desktopOverlay) : base
}
