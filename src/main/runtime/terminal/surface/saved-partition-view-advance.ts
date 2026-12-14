// Build the incremental LoadedWorkspaceLayoutRead and delta keys for view/fact-only window saves.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { structuralValuesEqual } from '../../../../shared/collections/structural-value-equality'
import { pickStoredFields } from '../../../../shared/workspace-layout/persistence/stored-record-fields'
import {
  VIEW_SESSION_FIELDS,
  type DesktopLayoutView
} from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { LoadedWorkspaceLayoutRead } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { hasOrphanBrowserTab } from './saved-partition-session-diff'
import type { PartitionLoad } from './workspace-layout-partition-reload'

export type SavedPartitionViewAdvanceInput = {
  hostId: WorkspaceSessionPartitionId
  previousSession: WorkspaceSessionState
  nextSession: WorkspaceSessionState
  owner: WeakKey | null | undefined
  desktopViewMaps: Pick<DesktopLayoutView, 'groups' | 'lastFocusedAt' | 'panes' | 'editorDrafts'>
  facts: LoadedWorkspaceLayoutRead['facts']
  changedWorkspaces: readonly string[]
}

export function buildViewWritePartitionAdvance(args: {
  previousSession: WorkspaceSessionState
  nextSession: WorkspaceSessionState
  previousLoad: PartitionLoad
  desktopViewMaps: Pick<DesktopLayoutView, 'groups' | 'lastFocusedAt' | 'panes' | 'editorDrafts'>
  facts: LoadedWorkspaceLayoutRead['facts']
  changedWorkspaces: readonly string[]
}): {
  prevLoaded: LoadedWorkspaceLayoutRead
  nextLoaded: LoadedWorkspaceLayoutRead
  deltaKeys: string[]
} | null {
  const { previousSession, nextSession, previousLoad, desktopViewMaps, facts, changedWorkspaces } =
    args
  if (
    previousSession === nextSession ||
    !previousLoad.refs ||
    previousLoad.refs.subsumedByKey.size > 0 ||
    Object.keys(nextSession.terminalSurfaceTombstonesByPaneKey ?? {}).length > 0
  ) {
    return null
  }
  if (
    previousSession.remoteSessionIdsByTabId !== nextSession.remoteSessionIdsByTabId &&
    !structuralValuesEqual(
      previousSession.remoteSessionIdsByTabId,
      nextSession.remoteSessionIdsByTabId
    )
  ) {
    return null
  }
  const viewDeltaKeys = new Set<string>(changedWorkspaces)
  if (previousSession.activeGroupIdByWorktree !== nextSession.activeGroupIdByWorktree) {
    const prevGroups = previousSession.activeGroupIdByWorktree ?? {}
    const nextGroups = nextSession.activeGroupIdByWorktree ?? {}
    for (const key of new Set([...Object.keys(prevGroups), ...Object.keys(nextGroups)])) {
      if (prevGroups[key] !== nextGroups[key]) {
        if (hasOrphanBrowserTab(previousSession, key) || hasOrphanBrowserTab(nextSession, key)) {
          return null
        }
        viewDeltaKeys.add(key)
      }
    }
  }
  const prevLoaded = previousLoad.loaded
  const nextLoaded: LoadedWorkspaceLayoutRead = {
    layout: prevLoaded.layout,
    desktopView: {
      ...pickStoredFields(nextSession, VIEW_SESSION_FIELDS),
      activeRepoId: nextSession.activeRepoId,
      activeWorktreeId: nextSession.activeWorktreeId,
      activeTabId: nextSession.activeTabId,
      ...desktopViewMaps
    },
    facts
  }
  return { prevLoaded, nextLoaded, deltaKeys: [...viewDeltaKeys] }
}
