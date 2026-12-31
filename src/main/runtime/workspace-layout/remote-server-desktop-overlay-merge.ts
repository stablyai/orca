// Merges desktop-only unsaved editor drafts and local webview pages onto a projected remote session copy.

import { omitStoredFields } from '../../../shared/workspace-layout/persistence/stored-record-fields'
import {
  unsavedDraftFiles,
  withUnsavedTexts
} from '../../../shared/workspace-session/repeated-editor-files'
import type { PureClientDesktopOverlay } from '../../../shared/workspace-session/pure-client-desktop-overlay'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../shared/workspace-session/workspace-session-state-types'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'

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
    // A server's floating tabs are never shown here, so windows recover the text at start.
    const recovery: Partial<PersistedOpenFile> = isFloatingWorkspaceId(wsKey)
      ? { fromProjectMove: true, workspaceMissing: true }
      : {}
    for (const file of files) {
      if (file.dirtyDraftContent === undefined) {
        continue
      }
      const bucket = (merged[wsKey] ??= [])
      const idx = bucket.findIndex((candidate) => candidate.filePath === file.filePath)
      if (idx !== -1) {
        // The overlay's draft replaces the tab's own, which is an older save of it.
        const tab = omitStoredFields(bucket[idx]!, ['dirtyDraftContent', 'lastKnownDiskSignature'])
        bucket[idx] = withUnsavedTexts(
          {
            ...tab,
            runtimeEnvironmentId: environmentId,
            ...(file.fromProjectMove ? { fromProjectMove: true } : {}),
            ...recovery
          },
          unsavedDraftFiles([file])
        )
      } else {
        bucket.push({ ...file, runtimeEnvironmentId: environmentId, ...recovery })
      }
    }
  }
  return merged
}

/** Merge desktop-only unsaved editor drafts and local webview pages onto a session copy. */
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
        const existingPages = browserPagesByWorkspace[tab.id]
        const overlayNotes = desktopOverlay.browserAnnotationsByPageId
        if (existingPages && existingPages.length > 0 && overlayNotes) {
          let changed = false
          const withNotes = existingPages.map((page) => {
            const notes = overlayNotes[page.id]
            if (!notes?.length || page.annotations?.length) {
              return page
            }
            changed = true
            return { ...page, annotations: [...notes] }
          })
          if (changed) {
            browserPagesByWorkspace[tab.id] = withNotes
          }
        }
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
