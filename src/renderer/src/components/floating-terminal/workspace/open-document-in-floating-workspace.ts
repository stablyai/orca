import type { FileDocument } from '../../../../../shared/file-listing/file-document'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import type { EditorFilesSlice } from '@/store/slices/editor/types/editor-files-slice'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type { OpenedTabFolder } from '@/components/tab-bar/folders/opened-tab-folder'

/** Open picker/shell-resolved absolute local files in the floating workspace; focused runtime routing would read the wrong machine. */
export function openDocumentInFloatingWorkspace(
  openFile: EditorFilesSlice['openFile'],
  document: Pick<FileDocument, 'filePath' | 'relativePath'>,
  options: { targetGroupId?: string; tabFolder?: OpenedTabFolder } = {}
) {
  return openFile(
    {
      filePath: document.filePath,
      relativePath: document.relativePath,
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      language: detectLanguage(document.relativePath),
      mode: 'edit',
      runtimeEnvironmentId: null
    },
    {
      preview: false,
      targetGroupId: options.targetGroupId,
      suppressActiveRuntimeFallback: true,
      tabFolder: options.tabFolder
    }
  )
}
