// Push desktop-only view content (local webview pages and unsaved editor drafts) for a frozen
// pure-client paired server to main's display-only last-seen store, outside profile-state.db.

import type { AppState } from '@/store/types'
import type { BrowserPage } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import type { PureClientDesktopOverlay } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { buildPersistedBrowserPagesByWorkspace } from '@/lib/workspace/persistence/workspace-session-browser-tabs'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '../../web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'
import { areDesktopPages } from './desktop-own-browser-tab'

function collectDesktopOverlay(
  state: AppState,
  environmentId: string
): PureClientDesktopOverlay | null {
  const rawPages: Record<string, BrowserPage[]> = {}
  for (const [browserWorkspaceId, pages] of Object.entries(state.browserPagesByWorkspace)) {
    if (!pages || pages.length === 0 || !areDesktopPages(state, pages)) {
      continue
    }
    const worktreeId = pages[0]?.worktreeId
    if (
      worktreeId &&
      mirroredRuntimeEnvironmentIdForWorkspace(state, worktreeId) === environmentId
    ) {
      rawPages[browserWorkspaceId] = pages
    }
  }
  const persistedPages =
    Object.keys(rawPages).length > 0
      ? buildPersistedBrowserPagesByWorkspace(
          rawPages,
          state.remoteBrowserPageHandlesByPageId,
          state.browserAnnotationsByPageId
        )
      : undefined

  const openFilesWithDrafts: Record<string, PersistedOpenFile[]> = {}
  for (const file of state.openFiles) {
    if (
      file.mode !== 'edit' ||
      file.runtimeEnvironmentId !== environmentId ||
      !file.isDirty ||
      file.readOnly === true
    ) {
      continue
    }
    const draft = state.editorDrafts[file.id]
    if (draft === undefined) {
      continue
    }
    const entry: PersistedOpenFile = {
      filePath: file.filePath,
      relativePath: file.relativePath,
      worktreeId: file.worktreeId,
      language: file.language,
      ...(file.isPreview ? { isPreview: true } : {}),
      runtimeEnvironmentId: environmentId,
      dirtyDraftContent: draft,
      ...(file.lastKnownDiskSignature
        ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
        : {})
    }
    ;(openFilesWithDrafts[file.worktreeId] ??= []).push(entry)
  }

  const hasPages = persistedPages !== undefined && Object.keys(persistedPages).length > 0
  const hasDrafts = Object.keys(openFilesWithDrafts).length > 0
  if (!hasPages && !hasDrafts) {
    return null
  }
  return {
    ...(hasPages ? { browserPagesByWorkspace: persistedPages } : {}),
    ...(hasDrafts ? { openFilesWithDrafts } : {})
  }
}

export function createPureClientDesktopOverlaySync(environmentId: string): {
  sync: (state: AppState, force?: boolean) => void
} {
  let lastPages: AppState['browserPagesByWorkspace'] | null = null
  let lastOpenFiles: AppState['openFiles'] | null = null
  let lastDrafts: AppState['editorDrafts'] | null = null
  let lastFingerprint = ''
  return {
    sync: (state, force = false) => {
      if (
        !force &&
        state.browserPagesByWorkspace === lastPages &&
        state.openFiles === lastOpenFiles &&
        state.editorDrafts === lastDrafts
      ) {
        return
      }
      lastPages = state.browserPagesByWorkspace
      lastOpenFiles = state.openFiles
      lastDrafts = state.editorDrafts
      const overlay = collectDesktopOverlay(state, environmentId)
      const fingerprint = overlay ? JSON.stringify(overlay) : ''
      if (fingerprint === lastFingerprint) {
        return
      }
      lastFingerprint = fingerprint
      void window.api?.session
        ?.savePureClientDesktopOverlay?.(environmentId, overlay ?? {})
        ?.catch?.(() => {})
    }
  }
}
