import type { OpenFile } from '../types/open-file'
import { buildOwnedEditorFileId, isSameEditorOwner, runtimeOwnerKey } from './editor-file-ids'
import { executionHostKey, executionHostMatches } from './windows-editor-path-aliases'

const documentKey = (file: OpenFile): string =>
  JSON.stringify([file.worktreeId, runtimeOwnerKey(file.runtimeEnvironmentId), file.filePath])

function editFilesByDocument(openFiles: readonly OpenFile[]): ReadonlyMap<string, OpenFile[]> {
  const files = new Map<string, OpenFile[]>()
  for (const file of openFiles) {
    if (file.mode !== 'edit') {
      continue
    }
    const key = documentKey(file)
    const bucket = files.get(key)
    if (bucket) {
      bucket.push(file)
    } else {
      files.set(key, [file])
    }
  }
  return files
}

/** Files that arrive under a bare path can take the id a preview knew its closed source by, and its
 *  own source can arrive under another: name each preview's own source, never another owner's file. */
export function markdownPreviewSourceLinker(
  openFiles: readonly OpenFile[]
): (file: OpenFile) => OpenFile {
  const byId = new Map(openFiles.map((file) => [file.id, file]))
  let sources: ReadonlyMap<string, OpenFile[]> | null = null
  return (file) => {
    if (file.mode !== 'markdown-preview') {
      return file
    }
    const previewHost = executionHostKey(file)
    const named = byId.get(file.markdownPreviewSourceFileId ?? file.filePath)
    // An undefined host is the workspace's own, which an open preview already resolved.
    if (
      named?.worktreeId === file.worktreeId &&
      (named.runtimeEnvironmentId === undefined ||
        isSameEditorOwner(named, file.worktreeId, file.runtimeEnvironmentId)) &&
      executionHostMatches(executionHostKey(named), previewHost)
    ) {
      return file
    }
    sources ??= editFilesByDocument(openFiles)
    const source = sources
      .get(documentKey(file))
      ?.find((candidate) => executionHostMatches(executionHostKey(candidate), previewHost))
    if (!source && !named) {
      return file
    }
    return {
      ...file,
      markdownPreviewSourceFileId:
        source?.id ??
        buildOwnedEditorFileId(
          file.filePath,
          file.worktreeId,
          file.runtimeEnvironmentId,
          previewHost
        )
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
