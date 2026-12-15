// Merges desktop-only unsaved editor drafts and local webview pages onto a projected remote session copy.

import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'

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
