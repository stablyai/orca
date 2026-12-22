import { useCallback } from 'react'
import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { appStoreActions } from '@/store/actions'

export function useOpenMarkdownDocument(
  activeFile: OpenFile,
  worktreePath: string | null,
  viewMode: MarkdownViewMode,
  refreshMarkdownDocuments: (requireFresh: boolean) => Promise<void>
): (document: MarkdownDocument, options?: { anchor?: string | null }) => Promise<void> {
  const worktreeId = activeFile.worktreeId
  const openFile = appStoreActions.openFile
  const openMarkdownPreview = appStoreActions.openMarkdownPreview
  return useCallback(
    async (document: MarkdownDocument, options: { anchor?: string | null } = {}): Promise<void> => {
      if (!worktreeId || !worktreePath) {
        return
      }
      let acquisition: ReturnType<typeof acquireEditorFileOperation>
      try {
        acquisition = acquireEditorFileOperation(useAppStore.getState, activeFile, {
          filePath: document.filePath,
          worktreePath
        })
        const stats = await statRuntimePath(acquisition.context, document.filePath)
        acquisition.assertCurrent()
        if (stats.isDirectory) {
          await refreshMarkdownDocuments(true)
          return
        }
      } catch {
        await refreshMarkdownDocuments(true)
        return
      }

      if (options.anchor || activeFile.mode === 'markdown-preview' || viewMode === 'preview') {
        // Preserve the reading surface; fragments only choose a heading within it.
        openMarkdownPreview(
          {
            filePath: document.filePath,
            relativePath: document.relativePath,
            worktreeId,
            language: 'markdown',
            runtimeEnvironmentId: acquisition.provenance.generation.route.runtimeEnvironmentId,
            operationProvenance: acquisition.provenance
          },
          { anchor: options.anchor }
        )
        return
      }

      openFile({
        filePath: document.filePath,
        relativePath: document.relativePath,
        worktreeId,
        language: 'markdown',
        runtimeEnvironmentId: acquisition.provenance.generation.route.runtimeEnvironmentId,
        operationProvenance: acquisition.provenance,
        mode: 'edit'
      })
    },
    [
      activeFile,
      openFile,
      openMarkdownPreview,
      refreshMarkdownDocuments,
      viewMode,
      worktreeId,
      worktreePath
    ]
  )
}
