import type { OpenFile } from '../types/open-file'
import { buildOwnedEditorFileId, isSameEditorOwner } from './editor-file-ids'

/** Files that arrive under a bare path can take the id a preview knew its closed source by, and its
 *  own source can arrive under another: name each preview's own source, never another owner's file. */
export function markdownPreviewSourceLinker(
  openFiles: readonly OpenFile[]
): (file: OpenFile) => OpenFile {
  const byId = new Map(openFiles.map((file) => [file.id, file]))
  return (file) => {
    if (file.mode !== 'markdown-preview') {
      return file
    }
    const named = byId.get(file.markdownPreviewSourceFileId ?? file.filePath)
    // An undefined host is the workspace's own, which an open preview already resolved.
    if (
      named?.worktreeId === file.worktreeId &&
      (named.runtimeEnvironmentId === undefined ||
        isSameEditorOwner(named, file.worktreeId, file.runtimeEnvironmentId))
    ) {
      return file
    }
    const source = openFiles.find(
      (open) =>
        open.mode === 'edit' &&
        open.filePath === file.filePath &&
        isSameEditorOwner(open, file.worktreeId, file.runtimeEnvironmentId)
    )
    if (!source && !named) {
      return file
    }
    return {
      ...file,
      markdownPreviewSourceFileId:
        source?.id ??
        buildOwnedEditorFileId(file.filePath, file.worktreeId, file.runtimeEnvironmentId)
    }
  }
}

/** The same list when no preview's source changed. */
export function linkMarkdownPreviewSources(openFiles: OpenFile[]): OpenFile[] {
  if (!openFiles.some((file) => file.mode === 'markdown-preview')) {
    return openFiles
  }
  const linked = openFiles.map(markdownPreviewSourceLinker(openFiles))
  return linked.some((file, index) => file !== openFiles[index]) ? linked : openFiles
}
