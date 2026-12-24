import { withMarkdownPreviewSource } from '@/store/slices/editor/file-ids/editor-file-ids'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

export function getEditorSaveTargetFile(
  activeFile: OpenFile,
  openFiles: OpenFile[]
): OpenFile | null {
  if (activeFile.mode !== 'markdown-preview') {
    return activeFile
  }
  const { markdownPreviewSourceFileId } = withMarkdownPreviewSource(activeFile, openFiles)
  return (
    openFiles.find(
      (openFile) => openFile.id === markdownPreviewSourceFileId && openFile.mode === 'edit'
    ) ?? null
  )
}
