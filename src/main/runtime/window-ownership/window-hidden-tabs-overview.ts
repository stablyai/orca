// Cross-window tab overview for Cmd+J: lists tabs in split workspaces owned by windows other than the caller.

import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowWorkspaceRef,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { OtherWindowTabOverview } from '../../../shared/window-ownership/window-ownership-contracts'
import {
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../shared/worktree/host-qualified-identity'
import type { LoadedWorkspaceLayoutRead } from '../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { ReportedEditorFile } from '../../../shared/workspace-layout/workspace-layout-reported-view'
import {
  editorFileKey,
  editorTabFile
} from '../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../shared/workspace-layout/workspace-layout-model'
import { shownFileExecutionHostId } from '#shared/workspace-layout/editor-tabs/workspace-layout-tab-host'
import type { WindowOwnershipPorts } from './window-ownership-ports'
import type { WindowOwnershipState } from './window-ownership-state'
import { fileBaseName } from '../files/file-paths'

export type WorkspaceTabOverviewEntry = Omit<OtherWindowTabOverview, 'windowKey'>

function shownFileLocation(
  tab: LayoutTab,
  workspace: WorkspaceLayout,
  workspaceKey: string,
  hostId: ExecutionHostId
): { filePath?: string; fileHostId?: ExecutionHostId } {
  const file = editorTabFile(workspace, tab.entityId)
  // A diff tab has no file record, only a view.
  const viewFile = workspace.editorViews?.[tab.id]?.file
  const filePath = file?.filePath ?? viewFile?.filePath
  const shownFile = viewFile ?? file
  const fileHostId = shownFile && shownFileExecutionHostId(shownFile, workspaceKey, hostId)
  return { ...(filePath ? { filePath } : {}), ...(fileHostId ? { fileHostId } : {}) }
}

function resolveTabTitle(
  tab: LayoutTab,
  workspace: WorkspaceLayout,
  workspaceKey: string,
  partition: LoadedWorkspaceLayoutRead,
  hostId: ExecutionHostId
): {
  title: string
  secondaryText?: string
  filePath?: string
  fileHostId?: ExecutionHostId
  url?: string
  faviconUrl?: string | null
  pageId?: string
} {
  const custom = tab.customTitle?.trim()
  const factLabel = partition.facts.tabLabels[workspaceKey]?.[tab.id]?.trim()
  if (tab.kind === 'terminal') {
    const rowTitle = partition.facts.terminalRows[tab.entityId]?.title?.trim()
    const title =
      custom ||
      tab.quickCommandLabel?.trim() ||
      tab.generatedTitle?.trim() ||
      rowTitle ||
      factLabel ||
      tab.terminal.defaultTitle?.trim() ||
      'Terminal'
    return { title }
  }
  if (tab.kind === 'browser') {
    const browserTab = workspace.browserTabs?.find((entry) => entry.id === tab.entityId)
    const live = partition.facts.browserTabs[workspaceKey]?.[tab.entityId]
    const url = live?.url || ''
    const title =
      custom || live?.title?.trim() || factLabel || browserTab?.label?.trim() || url || 'Browser'
    return {
      title,
      ...(url ? { url, secondaryText: url } : {}),
      faviconUrl: live?.faviconUrl ?? null,
      pageId: browserTab?.pageIds?.[0] ?? tab.entityId
    }
  }
  if (tab.kind === 'agent-session') {
    return { title: custom || factLabel || 'Chat' }
  }
  if (tab.kind === 'simulator') {
    return { title: custom || factLabel || 'Mobile Emulator' }
  }
  const file = editorTabFile(workspace, tab.entityId)
  const relativePath = file?.relativePath || file?.filePath
  const title =
    custom ||
    factLabel ||
    (relativePath ? fileBaseName(relativePath) : tab.kind === 'git-graph' ? 'Git Graph' : 'Editor')
  return {
    title,
    ...(file?.relativePath ? { secondaryText: file.relativePath } : {}),
    ...shownFileLocation(tab, workspace, workspaceKey, hostId)
  }
}

export type WorkspaceTabOverviewOptions = {
  readonly reportedEditorFilesForGroup?: (
    groupId: string,
    shownAs?: WorkspaceIdentity
  ) => Readonly<Record<string, ReportedEditorFile>> | undefined
}

function resolveTabDirty(
  tab: LayoutTab,
  workspace: WorkspaceLayout,
  workspaceKey: string,
  partition: LoadedWorkspaceLayoutRead,
  reportedEditorFiles: Readonly<Record<string, ReportedEditorFile>> | undefined
): boolean | undefined {
  if (tab.kind !== 'editor' && tab.kind !== 'diff') {
    return undefined
  }
  if (reportedEditorFiles !== undefined) {
    return reportedEditorFiles[tab.entityId]?.isDirty === true
  }
  if (tab.kind === 'diff') {
    return undefined
  }
  if (workspace.editorViews?.[tab.id]?.view.mode === 'markdown-preview') {
    return false
  }
  const file = editorTabFile(workspace, tab.entityId)
  if (!file) {
    return undefined
  }
  return (
    partition.desktopView.editorDrafts[workspaceKey]?.[editorFileKey(file)]?.dirtyDraftContent !==
    undefined
  )
}

/** Extract every tab of one loaded workspace partition into overview entries (group order). */
export function buildWorkspaceTabOverview(
  ws: WorkspaceIdentity,
  partition: LoadedWorkspaceLayoutRead | null | undefined,
  options?: WorkspaceTabOverviewOptions
): WorkspaceTabOverviewEntry[] {
  const workspaceKey = getWorktreeIdFromHostIdentity(ws)
  const workspace = partition?.layout.workspaces[workspaceKey]
  if (!partition || !workspace) {
    return []
  }
  const hostId: ExecutionHostId =
    getExecutionHostIdFromWorktreeHostIdentity(ws) ?? LOCAL_EXECUTION_HOST_ID
  const tabsById = new Map(workspace.tabs.map((tab) => [tab.id, tab]))
  const lastFocused = partition.desktopView.lastFocusedAt[workspaceKey]
  const out: WorkspaceTabOverviewEntry[] = []
  for (const group of workspace.groups) {
    const reportedEditorFiles = options?.reportedEditorFilesForGroup?.(group.id)
    for (const tabId of group.tabOrder) {
      const tab = tabsById.get(tabId)
      if (!tab) {
        continue
      }
      const details = resolveTabTitle(tab, workspace, workspaceKey, partition, hostId)
      const isDirty = resolveTabDirty(tab, workspace, workspaceKey, partition, reportedEditorFiles)
      const focusedAt = lastFocused?.[tab.id]
      out.push({
        hostId,
        workspaceKey,
        tabId: tab.id,
        entityId: tab.entityId,
        groupId: group.id,
        contentType: tab.kind,
        ...details,
        ...(tab.agentSessionAgent ? { agentSessionAgent: tab.agentSessionAgent } : {}),
        ...(isDirty !== undefined ? { isDirty } : {}),
        ...(focusedAt !== undefined ? { lastFocusedAt: focusedAt } : {}),
        createdAt: tab.createdAt
      })
    }
  }
  return out
}

const EMPTY_GROUP_MAP: ReadonlyMap<string, string> = new Map()

/**
 * Tabs of split workspaces and other windows' bot claims that live outside `askingWindowKey`.
 * `alsoIn` adds workspaces another window shows whole, which the tab switcher does not list.
 */
export function listOtherWindowTabsOf(
  state: WindowOwnershipState,
  ports: WindowOwnershipPorts,
  askingWindowKey: string,
  alsoIn: readonly WindowWorkspaceRef[] = []
): OtherWindowTabOverview[] {
  const botWindowKeys = new Set<string>()
  for (const [windowKey, claims] of state.claimsByWindow) {
    if (windowKey !== askingWindowKey && claims.some((claim) => claim.kind === 'bot')) {
      botWindowKeys.add(windowKey)
    }
  }
  const workspaces = new Set<WorkspaceIdentity>(state.appliedGroups.keys())
  const named = new Set(
    alsoIn.map(({ hostId, workspaceKey }) => workspaceIdentityOf(hostId, workspaceKey))
  )
  for (const ws of named) {
    if ((state.applied.get(ws) ?? MAIN_WINDOW_KEY) !== askingWindowKey) {
      workspaces.add(ws)
    }
  }
  if (botWindowKeys.size > 0) {
    for (const [ws, owner] of state.applied) {
      if (botWindowKeys.has(owner) && state.claimByWorkspace.get(ws)?.startsWith('bot:')) {
        workspaces.add(ws)
      }
    }
  }
  const results: OtherWindowTabOverview[] = []
  for (const ws of workspaces) {
    const claimedGroups = state.appliedGroups.get(ws) ?? EMPTY_GROUP_MAP
    const wsOwner = state.applied.get(ws) ?? MAIN_WINDOW_KEY
    const workspaceKey = getWorktreeIdFromHostIdentity(ws)
    const readReported = ports.layout.reportedEditorFiles
    const getWindowId = ports.windows.getWindowId
    const entries = ports.layout.readWorkspaceTabOverview?.(ws, {
      isNamed: named.has(ws),
      ...(readReported && getWindowId
        ? {
            reportedEditorFilesForGroup: (groupId, shownAs = ws) => {
              const windowId = getWindowId(
                state.appliedGroups.get(shownAs)?.get(groupId) ??
                  state.applied.get(shownAs) ??
                  MAIN_WINDOW_KEY
              )
              return windowId !== null ? readReported(workspaceKey, windowId) : undefined
            }
          }
        : {})
    })
    if (entries) {
      for (const entry of entries) {
        const ownerWindowKey = claimedGroups.get(entry.groupId) ?? wsOwner
        if (ownerWindowKey === askingWindowKey) {
          continue
        }
        results.push({ ...entry, windowKey: ownerWindowKey })
      }
      continue
    }
    // Fallback when a fake layout port only implements readWorkspace + tabLabel.
    const layout = state.readWorkspace(ws)
    if (!layout) {
      continue
    }
    const hostId: ExecutionHostId =
      getExecutionHostIdFromWorktreeHostIdentity(ws) ?? LOCAL_EXECUTION_HOST_ID
    const tabsById = new Map(layout.tabs.map((tab) => [tab.id, tab]))
    for (const group of layout.groups) {
      const ownerWindowKey = claimedGroups.get(group.id) ?? wsOwner
      if (ownerWindowKey === askingWindowKey) {
        continue
      }
      for (const tabId of group.tabOrder) {
        const tab = tabsById.get(tabId)
        if (!tab) {
          continue
        }
        const label =
          tab.customTitle?.trim() ||
          ports.layout.tabLabel?.(ws, tab.id)?.trim() ||
          (tab.kind === 'terminal' ? 'Terminal' : tab.id)
        results.push({
          windowKey: ownerWindowKey,
          hostId,
          workspaceKey,
          tabId: tab.id,
          entityId: tab.entityId,
          groupId: group.id,
          contentType: tab.kind,
          title: label,
          ...(tab.agentSessionAgent ? { agentSessionAgent: tab.agentSessionAgent } : {}),
          createdAt: tab.createdAt
        })
      }
    }
  }
  return results
}
