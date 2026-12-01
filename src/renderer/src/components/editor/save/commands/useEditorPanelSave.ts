import { useCallback, useContext } from 'react'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { attemptEditorFileSave, confirmEditorUtf8Conversion } from './editor-file-save-attempt'
import { getEditorSaveTargetFile } from '../queue/editor-save-target'
import { confirmPushedStackCommitRewrite } from '../../stack-commit-edit/stack-commit-pushed-consent'

type UseEditorPanelSaveParams = {
  activeFile: OpenFile | null
  openFiles: OpenFile[]
  requestRenameForFile: (fileId: string) => void
}

export function useEditorPanelSave({
  activeFile,
  openFiles,
  requestRenameForFile
}: UseEditorPanelSaveParams) {
  // Why the bare context: panels rendered outside the provider (tests, isolated surfaces) just refuse.
  const confirm = useContext(ConfirmationDialogContext)
  const handleSaveForFile = useCallback(
    async (file: OpenFile | null, content: string): Promise<boolean> => {
      if (!file) {
        return false
      }
      const saveTargetFile = getEditorSaveTargetFile(file, openFiles)
      if (!saveTargetFile) {
        return false
      }
      if (saveTargetFile.isUntitled) {
        requestRenameForFile(saveTargetFile.id)
        return false
      }
      if (
        !(await confirmPushedStackCommitRewrite(
          saveTargetFile,
          saveTargetFile.relativePath,
          confirm
        ))
      ) {
        return false
      }
      return attemptEditorFileSave(
        { fileId: saveTargetFile.id, fallbackContent: content },
        confirm ? () => confirmEditorUtf8Conversion(confirm, saveTargetFile.filePath) : undefined
      )
    },
    [confirm, openFiles, requestRenameForFile]
  )
  const handleSave = useCallback(
    (content: string): Promise<boolean> => handleSaveForFile(activeFile, content),
    [activeFile, handleSaveForFile]
  )
  return { handleSave, handleSaveForFile }
}
