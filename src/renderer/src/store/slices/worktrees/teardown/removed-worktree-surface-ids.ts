import type { AppState } from '../../../types'
import {
  shownEditorEntityOutside,
  shownOutside
} from '../../../workspace-layout/frames/frame-records-shown-outside'

export type WorktreeSurfaceState = Pick<
  AppState,
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'browserTabsByWorktree'
  | 'browserPagesByWorkspace'
  | 'openFiles'
>

export type WorktreeSurfaceIds = {
  readonly tabIds: readonly string[]
  readonly browserWorkspaceIds: readonly string[]
  readonly pageIds: readonly string[]
  readonly fileIds: readonly string[]
}

export function captureWorktreeSurfaceIds(
  state: WorktreeSurfaceState,
  worktreeId: string
): WorktreeSurfaceIds {
  const browserWorkspaceIds = (state.browserTabsByWorktree[worktreeId] ?? []).map((tab) => tab.id)
  return {
    tabIds: [
      ...(state.tabsByWorktree[worktreeId] ?? []),
      ...(state.unifiedTabsByWorktree[worktreeId] ?? [])
    ].map((tab) => tab.id),
    browserWorkspaceIds,
    pageIds: browserWorkspaceIds.flatMap((id) =>
      (state.browserPagesByWorkspace[id] ?? []).map((page) => page.id)
    ),
    fileIds: state.openFiles.flatMap((file) =>
      file.worktreeId !== worktreeId
        ? []
        : file.markdownPreviewSourceFileId
          ? [file.id, file.markdownPreviewSourceFileId]
          : [file.id]
    )
  }
}

/** The captured surfaces no list shows any more; one that moved or reopened keeps its records. */
export function withoutShownSurfaceIds(
  state: WorktreeSurfaceState,
  captured: WorktreeSurfaceIds
): WorktreeSurfaceIds {
  const terminalTabShown = shownOutside(state.tabsByWorktree, [])
  const unifiedTabShown = shownOutside(state.unifiedTabsByWorktree, [])
  const browserTabShown = shownOutside(state.browserTabsByWorktree, [])
  const editorShown = shownEditorEntityOutside(state.unifiedTabsByWorktree, [])
  const shownPageIds = new Set(
    Object.values(state.browserPagesByWorkspace).flatMap((pages) => pages.map((page) => page.id))
  )
  const openFileIds = new Set(
    state.openFiles.flatMap((file) => [file.id, file.markdownPreviewSourceFileId])
  )
  return {
    tabIds: captured.tabIds.filter((id) => !terminalTabShown(id) && !unifiedTabShown(id)),
    browserWorkspaceIds: captured.browserWorkspaceIds.filter((id) => !browserTabShown(id)),
    pageIds: captured.pageIds.filter((id) => !shownPageIds.has(id)),
    fileIds: captured.fileIds.filter((id) => !openFileIds.has(id) && !editorShown(id))
  }
}
