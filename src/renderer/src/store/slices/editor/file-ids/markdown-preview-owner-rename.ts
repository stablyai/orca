import { moveMarkdownPreviewOwner } from '../../../../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import type { AppState } from '../../../types'
import type { OpenFilePathRekey } from '../types/open-file-path-rekey'
import { buildOwnedEditorFileId } from './editor-file-ids'
import { rekeyOpenFilesPatch } from './rekey-open-files-action'

/** `patch`, which renamed a workspace, with its previews' ids renamed too: a new workspace at the
 *  old path mints the old ids again. */
export function withRenamedPreviewOwners(
  state: AppState,
  patch: Partial<AppState>,
  oldWorktreeId: string,
  newWorktreeId: string
): Partial<AppState> {
  const files = patch.openFiles ?? []
  const rekeys: OpenFilePathRekey[] = []
  for (const file of files) {
    const newFileId = moveMarkdownPreviewOwner(file.id, oldWorktreeId, newWorktreeId)
    if (file.worktreeId !== newWorktreeId || newFileId === file.id) {
      continue
    }
    const sourceId = file.markdownPreviewSourceFileId
    rekeys.push({
      oldFileId: file.id,
      newFileId,
      oldFilePath: file.filePath,
      newFilePath: file.filePath,
      newRelativePath: file.relativePath,
      newMarkdownPreviewSourceFileId: files.some((open) => open.id === sourceId)
        ? sourceId
        : buildOwnedEditorFileId(file.filePath, newWorktreeId, file.runtimeEnvironmentId)
    })
  }
  if (rekeys.length === 0) {
    return withRenamedActivePreview(state, patch, oldWorktreeId, newWorktreeId)
  }
  // Main's frame can bring the renamed preview first; it is the same document.
  const renamedIds = new Set(rekeys.map((rekey) => rekey.newFileId))
  const openFiles = files.filter((file) => !renamedIds.has(file.id))
  const rekeyed = rekeyOpenFilesPatch({ ...state, ...patch, openFiles }, rekeys, undefined)
  const renamed = rekeyed.ok ? { ...patch, ...rekeyed.patch } : patch
  return withRenamedActivePreview(state, renamed, oldWorktreeId, newWorktreeId)
}

/** Main's frame can replace the preview before the rename reaches the window's selection. */
function withRenamedActivePreview(
  state: AppState,
  patch: Partial<AppState>,
  oldWorktreeId: string,
  newWorktreeId: string
): Partial<AppState> {
  const { activeFileId, openFiles } = { ...state, ...patch }
  if (!activeFileId || openFiles.some((file) => file.id === activeFileId)) {
    return patch
  }
  const renamedId = moveMarkdownPreviewOwner(activeFileId, oldWorktreeId, newWorktreeId)
  return renamedId === activeFileId ? patch : { ...patch, activeFileId: renamedId }
}
