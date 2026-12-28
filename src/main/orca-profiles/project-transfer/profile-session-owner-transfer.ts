import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type { SleepingAgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  BrowserPage,
  BrowserWorkspace
} from '../../../shared/browser/workspaces/browser-workspace-types'
import { remapBrowserPageDocLocation } from '../../../shared/browser/workspaces/browser-page-doc-location'
import {
  moveMarkdownPreviewOwner,
  parseMarkdownPreviewFileId
} from '../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import type { Tab, TabGroup } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../shared/workspace-layout/terminal-tab-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { isWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { SESSION_FIELDS_COPIED_BY_OWNER_KEY } from './profile-project-session-field-disposition'
import { mapMarkdownFrontmatterVisible } from './profile-session-markdown-transfer'

import {
  ownedEditorFileId,
  paneBelongsToTabs,
  parseOwnedEditorFileId
} from '#shared/workspace-session/workspace-session-pane-ownership'

export type SessionOwnerProjection = {
  mapOwnerKey: (ownerKey: string) => string | null
  mapWorktreeId: (worktreeId: string) => string
  /** Keep only records that can still resume after transfer. */
  projectSleepingAgentSession?: (
    record: SleepingAgentSessionRecord
  ) => SleepingAgentSessionRecord | null
  /** Project focus when selected entities are dormant. */
  projectSessionFocus?: (args: {
    source: WorkspaceSessionState
    transferred: WorkspaceSessionState
    terminalTabIds: ReadonlySet<string>
  }) => void
}

export function extractSessionOwnersForTransfer(
  session: WorkspaceSessionState | undefined,
  projection: SessionOwnerProjection
): WorkspaceSessionState {
  const source = session ?? getDefaultWorkspaceSession()
  const transferred = getDefaultWorkspaceSession()
  const terminalTabIds = new Set<string>()
  const browserWorkspaceIds = new Set<string>()
  const mapOwnerRecord = <T>(
    record: Record<string, T> | undefined,
    mapValue: (value: T) => T
  ): Record<string, T> => {
    const next: Record<string, T> = {}
    for (const [ownerKey, value] of Object.entries(record ?? {})) {
      const nextOwnerKey = projection.mapOwnerKey(ownerKey)
      if (nextOwnerKey) {
        next[nextOwnerKey] = mapValue(value)
      }
    }
    return next
  }
  transferred.tabsByWorktree = mapOwnerRecord(source.tabsByWorktree, (tabs) =>
    tabs.map((tab) => {
      terminalTabIds.add(tab.id)
      return mapTerminalTab(tab, projection)
    })
  )
  // Unified-tab-only terminals still need their layouts and pane metadata transferred.
  for (const [ownerKey, tabs] of Object.entries(source.unifiedTabs ?? {})) {
    if (!projection.mapOwnerKey(ownerKey)) {
      continue
    }
    for (const tab of tabs) {
      if (tab.contentType === 'terminal') {
        terminalTabIds.add(tab.id)
        terminalTabIds.add(tab.entityId)
      }
    }
  }
  transferred.openFilesByWorktree = mapOwnerRecord(source.openFilesByWorktree, (files) =>
    files.map((file) => mapOpenFile(file, projection))
  )
  transferred.markdownFrontmatterVisible = mapMarkdownFrontmatterVisible(source, projection)
  transferred.browserTabsByWorktree = mapOwnerRecord(source.browserTabsByWorktree, (tabs) =>
    tabs.map((tab) => {
      browserWorkspaceIds.add(tab.id)
      return mapBrowserWorkspace(tab, projection)
    })
  )
  transferred.browserPagesByWorkspace = copyBrowserPages(
    source.browserPagesByWorkspace,
    browserWorkspaceIds,
    projection
  )
  for (const field of SESSION_FIELDS_COPIED_BY_OWNER_KEY) {
    const record = source[field] as Record<string, unknown> | undefined
    ;(transferred as Record<string, unknown>)[field] = mapOwnerRecord(record, (value) =>
      field === 'activeFileIdByWorktree' && typeof value === 'string'
        ? mapEditorOwner(value, projection)
        : structuredClone(value)
    )
  }
  transferred.unifiedTabs = mapOwnerRecord(source.unifiedTabs, (tabs) =>
    tabs.map((tab) => mapUnifiedTab(tab, projection))
  )
  transferred.tabGroups = mapOwnerRecord(source.tabGroups, (groups) =>
    groups.map((group) => mapTabGroup(group, projection))
  )
  transferred.terminalLayoutsByTabId = Object.fromEntries(
    [...terminalTabIds].flatMap((tabId) => {
      const layout = source.terminalLayoutsByTabId?.[tabId]
      return layout ? [[tabId, structuredClone(layout)] as const] : []
    })
  )
  if (source.localOnlyScrollbackByTabId) {
    transferred.localOnlyScrollbackByTabId = Object.fromEntries(
      Object.entries(source.localOnlyScrollbackByTabId)
        .filter(([tabId]) => terminalTabIds.has(tabId))
        .map(([tabId, buffers]) => [tabId, structuredClone(buffers)])
    )
  }
  transferred.terminalPtyIncarnationsByPaneKey = Object.fromEntries(
    Object.entries(source.terminalPtyIncarnationsByPaneKey ?? {}).filter(([paneKey]) =>
      paneBelongsToTabs(paneKey, terminalTabIds)
    )
  )
  transferred.terminalSurfaceTombstonesByPaneKey = Object.fromEntries(
    Object.entries(source.terminalSurfaceTombstonesByPaneKey ?? {}).flatMap(
      ([paneKey, tombstone]) =>
        projection.mapOwnerKey(tombstone.worktreeId)
          ? [
              [
                paneKey,
                {
                  ...structuredClone(tombstone),
                  worktreeId: projection.mapWorktreeId(tombstone.worktreeId)
                }
              ] as const
            ]
          : []
    )
  )
  projection.projectSessionFocus?.({ source, transferred, terminalTabIds })
  if (projection.projectSleepingAgentSession) {
    const sleepingAgentSessionsByPaneKey = Object.fromEntries(
      Object.entries(source.sleepingAgentSessionsByPaneKey ?? {}).flatMap(([paneKey, record]) => {
        const projected = projection.projectSleepingAgentSession?.(record)
        return projected ? [[paneKey, projected] as const] : []
      })
    )
    if (Object.keys(sleepingAgentSessionsByPaneKey).length > 0) {
      transferred.sleepingAgentSessionsByPaneKey = sleepingAgentSessionsByPaneKey
    }
  }
  transferred.activeWorktreeIdsOnShutdown = source.activeWorktreeIdsOnShutdown
    ?.filter((worktreeId) => projection.mapOwnerKey(worktreeId) !== null)
    .map(projection.mapWorktreeId)
  const activeWorktreeId = source.activeWorktreeId
    ? projection.mapOwnerKey(source.activeWorktreeId)
    : null
  if (activeWorktreeId) {
    transferred.activeWorktreeId = projection.mapWorktreeId(source.activeWorktreeId!)
  }
  const activeWorkspaceKey = source.activeWorkspaceKey
    ? projection.mapOwnerKey(source.activeWorkspaceKey)
    : null
  if (activeWorkspaceKey && isWorkspaceKey(activeWorkspaceKey)) {
    transferred.activeWorkspaceKey = activeWorkspaceKey
  }
  return transferred
}

export function hasTransferredSessionState(session: WorkspaceSessionState): boolean {
  return (
    Object.keys(session.tabsByWorktree ?? {}).length > 0 ||
    Object.keys(session.openFilesByWorktree ?? {}).length > 0 ||
    Object.keys(session.markdownFrontmatterVisible ?? {}).length > 0 ||
    Object.keys(session.browserTabsByWorktree ?? {}).length > 0 ||
    Object.keys(session.browserPagesByWorkspace ?? {}).length > 0 ||
    Object.keys(session.unifiedTabs ?? {}).length > 0 ||
    Object.keys(session.tabGroups ?? {}).length > 0 ||
    Object.keys(session.terminalLayoutsByTabId ?? {}).length > 0 ||
    SESSION_FIELDS_COPIED_BY_OWNER_KEY.some(
      (field) => Object.keys(session[field] ?? {}).length > 0
    ) ||
    Object.keys(session.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0 ||
    Object.keys(session.terminalPtyIncarnationsByPaneKey ?? {}).length > 0 ||
    Boolean(session.activeWorktreeId || session.activeWorkspaceKey) ||
    (session.activeWorktreeIdsOnShutdown?.length ?? 0) > 0
  )
}

function mapTerminalTab(tab: TerminalTab, projection: SessionOwnerProjection): TerminalTab {
  const { pendingActivationSpawn: _pendingActivationSpawn, ...persisted } = tab
  return {
    ...structuredClone(persisted),
    worktreeId: projection.mapWorktreeId(tab.worktreeId)
  }
}

function mapOpenFile(
  file: PersistedOpenFile,
  projection: SessionOwnerProjection
): PersistedOpenFile {
  return {
    ...structuredClone(file),
    worktreeId: projection.mapWorktreeId(file.worktreeId)
  }
}

function mapBrowserWorkspace(
  workspace: BrowserWorkspace,
  projection: SessionOwnerProjection
): BrowserWorkspace {
  return {
    ...structuredClone(workspace),
    worktreeId: projection.mapWorktreeId(workspace.worktreeId),
    ...(workspace.docLocation
      ? {
          docLocation: remapBrowserPageDocLocation(
            workspace.docLocation,
            workspace.docLocation.worktreeId,
            projection.mapWorktreeId(workspace.docLocation.worktreeId)
          )
        }
      : {}),
    // Browser profiles and partitions belong to the source profile.
    sessionProfileId: null,
    sessionPartition: null
  }
}

function mapBrowserPage(page: BrowserPage, projection: SessionOwnerProjection): BrowserPage {
  return {
    ...structuredClone(page),
    worktreeId: projection.mapWorktreeId(page.worktreeId),
    ...(page.docLocation
      ? {
          docLocation: remapBrowserPageDocLocation(
            page.docLocation,
            page.docLocation.worktreeId,
            projection.mapWorktreeId(page.docLocation.worktreeId)
          )
        }
      : {})
  }
}

function copyBrowserPages(
  pagesByWorkspace: Record<string, BrowserPage[]> | undefined,
  workspaceIds: ReadonlySet<string>,
  projection: SessionOwnerProjection
): Record<string, BrowserPage[]> {
  const next: Record<string, BrowserPage[]> = {}
  for (const [workspaceId, pages] of Object.entries(pagesByWorkspace ?? {})) {
    if (workspaceIds.has(workspaceId)) {
      next[workspaceId] = pages.map((page) => mapBrowserPage(page, projection))
    }
  }
  return next
}

function mapUnifiedTab(tab: Tab, projection: SessionOwnerProjection): Tab {
  return {
    ...structuredClone(tab),
    entityId:
      tab.contentType === 'editor' ? mapEditorOwner(tab.entityId, projection) : tab.entityId,
    worktreeId: projection.mapWorktreeId(tab.worktreeId)
  }
}

function mapEditorOwner(fileId: string, projection: SessionOwnerProjection): string {
  const file = parseOwnedEditorFileId(fileId)
  if (file) {
    return ownedEditorFileId(
      file.filePath,
      projection.mapWorktreeId(file.worktreeId),
      file.runtimeKey
    )
  }
  const owner = parseMarkdownPreviewFileId(fileId)?.worktreeId
  return owner ? moveMarkdownPreviewOwner(fileId, owner, projection.mapWorktreeId(owner)) : fileId
}

function mapTabGroup(group: TabGroup, projection: SessionOwnerProjection): TabGroup {
  return { ...structuredClone(group), worktreeId: projection.mapWorktreeId(group.worktreeId) }
}
