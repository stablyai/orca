// A folder project's file can also be open in another workspace's tab bar, where the held view names its owner.

import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import {
  moveOpenEditorFileId,
  ownedEditorFileId
} from '../../../../shared/workspace-session/workspace-session-pane-ownership'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { LayoutEditorView } from '../../../../shared/workspace-layout/editor-tabs/layout-editor-view'
import { movedFilePathsOf } from '../../tracking-repos/worktree-identity-session-migration'
import type { StoreRuntimeState } from '../store-runtime-state'
import { keepPartitionHeldLayout, partitionHeldLayoutOf } from './held-layouts'

const isRemoteFile = (file: LayoutEditorView['file']): boolean =>
  Boolean(file.runtimeEnvironmentId?.trim() || file.externalSshTargetId)

/** Held views are gone after a restart: restores those of moving files, unless several saved files fit the tab. */
export function holdSavedPlacedEditorTabs(
  runtime: Pick<StoreRuntimeState, 'state' | 'heldLayouts'>,
  movingWorktreeIds: ReadonlySet<string>
): void {
  const { workspaceSession, workspaceSessionsByHostId } = runtime.state
  const tabsByKey = Object.entries(workspaceSession.unifiedTabs ?? {})
  const shownIds = new Set(tabsByKey.flatMap(([, tabs]) => tabs.map((tab) => tab.entityId)))
  const filesById = new Map<string, LayoutEditorView['file'][]>()
  for (const session of [workspaceSession, ...Object.values(workspaceSessionsByHostId ?? {})]) {
    for (const [key, files] of Object.entries(session?.openFilesByWorktree ?? {})) {
      const worktreeId = normalizeWorkspaceSessionKeyToWorkspaceId(key)
      for (const file of files) {
        const { filePath, relativePath, language, runtimeEnvironmentId } = file
        const ownedId = ownedEditorFileId(filePath, worktreeId, runtimeEnvironmentId)
        // A file some tab names by its owned id never restores under its bare path.
        const id = shownIds.has(ownedId) ? ownedId : filePath
        const owned = {
          worktreeId,
          filePath,
          relativePath,
          language,
          ...(runtimeEnvironmentId ? { runtimeEnvironmentId } : {}),
          ...(file.externalSshTargetId ? { externalSshTargetId: file.externalSshTargetId } : {}),
          ...(file.readOnly ? { readOnly: true } : {})
        }
        filesById.set(id, [...(filesById.get(id) ?? []), owned])
      }
    }
  }
  const held = { ...partitionHeldLayoutOf(runtime, LOCAL_EXECUTION_HOST_ID) }
  for (const [key, tabs] of tabsByKey) {
    if (movingWorktreeIds.has(normalizeWorkspaceSessionKeyToWorkspaceId(key))) {
      continue
    }
    for (const tab of tabs) {
      const [file, ...others] = filesById.get(tab.entityId) ?? []
      if (
        tab.contentType === 'editor' &&
        !held[key]?.views?.[tab.id] &&
        file?.worktreeId &&
        movingWorktreeIds.has(file.worktreeId) &&
        others.length === 0
      ) {
        const views = { ...held[key]?.views, [tab.id]: { view: { mode: 'edit' as const }, file } }
        held[key] = { ...held[key], views }
      }
    }
  }
  keepPartitionHeldLayout(runtime, LOCAL_EXECUTION_HOST_ID, held)
}

/** Renames the edit tabs other workspaces show of a moving folder project's files. */
export function movePlacedEditorTabs(
  runtime: Pick<StoreRuntimeState, 'heldLayouts'>,
  session: WorkspaceSessionState,
  oldWorktreeId: string,
  newWorktreeId: string
): WorkspaceSessionState {
  const fromPath = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
  const toPath = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
  const held = partitionHeldLayoutOf(runtime, LOCAL_EXECUTION_HOST_ID)
  const ownKeys = [oldWorktreeId, worktreeWorkspaceKey(oldWorktreeId)]
  const isPlaced = ({ view, file }: LayoutEditorView): boolean =>
    view.mode === 'edit' && file.worktreeId === oldWorktreeId
  const placements = Object.entries(held).filter(
    ([key, { views }]) => !ownKeys.includes(key) && Object.values(views ?? {}).some(isPlaced)
  )
  if (!fromPath || !toPath || placements.length === 0) {
    return session
  }
  const files = [
    ...ownKeys.flatMap((key) => session.openFilesByWorktree?.[key] ?? []),
    ...placements.flatMap(([, { views }]) =>
      Object.values(views ?? {}).flatMap((view) => (isPlaced(view) ? [view.file] : []))
    )
  ]
  const movedFilePath = movedFilePathsOf(
    files.filter((file) => !isRemoteFile(file)).map((file) => file.filePath),
    fromPath,
    toPath
  )
  const nextHeld = { ...held }
  const unifiedTabs = { ...session.unifiedTabs }
  const tabGroups = { ...session.tabGroups }
  for (const [key, entry] of placements) {
    const movedIds = new Map<string, string>()
    const movedId = (id: string): string => movedIds.get(id) ?? id
    const views = { ...entry.views }
    for (const tab of unifiedTabs[key] ?? []) {
      const view = views[tab.id]
      if (view && isPlaced(view)) {
        const { filePath, relativePath } = view.file
        const newPath = isRemoteFile(view.file) ? filePath : movedFilePath(filePath)
        movedIds.set(
          tab.entityId,
          moveOpenEditorFileId(tab.entityId, oldWorktreeId, newWorktreeId, () => newPath)
        )
        delete views[tab.id]
        views[movedId(tab.id)] = {
          ...view,
          file: {
            ...view.file,
            worktreeId: newWorktreeId,
            filePath: newPath,
            relativePath: relativePath === filePath ? newPath : relativePath
          }
        }
      }
    }
    nextHeld[key] = { ...entry, views }
    unifiedTabs[key] = (unifiedTabs[key] ?? []).map((tab) =>
      movedIds.has(tab.entityId)
        ? { ...tab, id: movedId(tab.id), entityId: movedId(tab.entityId) }
        : tab
    )
    tabGroups[key] = (tabGroups[key] ?? []).map((group) => ({
      ...group,
      activeTabId: group.activeTabId && movedId(group.activeTabId),
      tabOrder: group.tabOrder.map(movedId),
      ...(group.recentTabIds ? { recentTabIds: group.recentTabIds.map(movedId) } : {})
    }))
  }
  keepPartitionHeldLayout(runtime, LOCAL_EXECUTION_HOST_ID, nextHeld)
  return { ...session, unifiedTabs, tabGroups }
}
