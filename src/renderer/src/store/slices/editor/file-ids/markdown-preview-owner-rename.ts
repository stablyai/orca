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
  const files = patch.openFiles ?? state.openFiles
  const openFileIds = new Set<string | undefined>(files.map((file) => file.id))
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
      newMarkdownPreviewSourceFileId: openFileIds.has(sourceId)
        ? sourceId
        : buildOwnedEditorFileId(file.filePath, newWorktreeId, file.runtimeEnvironmentId)
    })
  }
  // Main's frame can bring the renamed preview first; it is the same document.
  const renamedIds = new Set(rekeys.map((rekey) => rekey.newFileId))
  const openFiles = files.filter((file) => !renamedIds.has(file.id))
  const renamed = { ...state, ...patch, openFiles }
  // That frame can also leave the window's selection on the id it replaced.
  const selected = renamed.activeFileId
  const selectedFileId =
    selected && !openFileIds.has(selected)
      ? moveMarkdownPreviewOwner(selected, oldWorktreeId, newWorktreeId)
      : selected
  if (rekeys.length === 0 && selectedFileId === selected) {
    return patch
  }
  const rekeyed = rekeyOpenFilesPatch(renamed, rekeys, undefined, selectedFileId)
  return rekeyed.ok ? { ...patch, ...rekeyed.patch } : patch
}
