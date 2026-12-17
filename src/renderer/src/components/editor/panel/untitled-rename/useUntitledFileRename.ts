import { isDeferredUntitledFile } from '@/lib/editor/file-operations/deferred-untitled-file'
import { useCallback, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { dirname, joinPath } from '@/lib/path'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { createRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { executeOpenEditorPathMove } from '@/lib/editor/file-operations/execute-open-editor-path-move'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { requestEditorFileSave, requestEditorSaveQuiesce } from '../../autosave/editor-autosave'
import { getUntitledFileRoot } from './untitled-file-rename-path'

type UseUntitledFileRenameParams = {
  openFiles: OpenFile[]
  clearUntitled: (fileId: string) => void
}

type UseUntitledFileRenameResult = {
  renameDialogFileId: string | null
  renameDialogFile: OpenFile | null
  renameError: string | null
  requestRenameForFile: (fileId: string) => void
  closeRenameDialog: () => void
  handleRenameConfirm: (newRelPath: string) => Promise<void>
}

export function useUntitledFileRename({
  openFiles,
  clearUntitled
}: UseUntitledFileRenameParams): UseUntitledFileRenameResult {
  const [renameDialogFileId, setRenameDialogFileId] = useState<string | null>(null)
  const [renameError, setRenameError] = useState<string | null>(null)
  const renameDialogFile = renameDialogFileId
    ? (openFiles.find((f) => f.id === renameDialogFileId) ?? null)
    : null

  const closeRenameDialog = useCallback((): void => {
    setRenameDialogFileId(null)
    setRenameError(null)
  }, [])

  const handleRenameConfirm = useCallback(
    async (newRelPath: string) => {
      if (!renameDialogFile) {
        return
      }
      try {
        const oldPath = renameDialogFile.filePath
        const worktreeRoot = getUntitledFileRoot(renameDialogFile)
        const newPath = joinPath(worktreeRoot, newRelPath)
        const acquisition = acquireEditorFileOperation(useAppStore.getState, renameDialogFile)
        const fileContext = { ...acquisition.mutationContext(), worktreePath: worktreeRoot }

        const destinationExists =
          newPath !== oldPath && (await runtimePathExists(fileContext, newPath))
        acquisition.assertCurrent()
        if (destinationExists) {
          setRenameError(
            translate(
              'auto.components.editor.UntitledFileRenameDialog.nameTaken',
              'A file with that name already exists'
            )
          )
          return
        }

        await requestEditorSaveQuiesce({ fileId: renameDialogFile.id })
        acquisition.assertCurrent()
        const state = useAppStore.getState()
        const draft = state.editorDrafts[renameDialogFile.id]
        const file = state.openFiles.find((item) => item.id === renameDialogFile.id)
        if (draft !== undefined || isDeferredUntitledFile(file)) {
          try {
            await requestEditorFileSave({
              fileId: renameDialogFile.id,
              fallbackContent: draft ?? ''
            })
          } catch {
            setRenameError(
              translate(
                'auto.components.editor.UntitledFileRenameDialog.saveFailed',
                'Failed to save file'
              )
            )
            return
          }
        }

        acquisition.assertCurrent()
        if (newPath === oldPath) {
          clearUntitled(renameDialogFile.id)
          closeRenameDialog()
          return
        }

        const newDir = dirname(newPath)
        if (newDir !== worktreeRoot && !(await runtimePathExists(fileContext, newDir))) {
          acquisition.assertCurrent()
          await createRuntimePath(fileContext, newDir, 'directory')
        }
        acquisition.assertCurrent()

        // Retarget the untitled tab in place (the coordinator's rekey consumes
        // its untitled status on this explicit rename), instead of close+reopen.
        await executeOpenEditorPathMove({
          context: fileContext,
          fromPath: oldPath,
          toPath: newPath,
          worktreeId: renameDialogFile.worktreeId,
          worktreePath: worktreeRoot
        })
        closeRenameDialog()
      } catch (err) {
        setRenameError(err instanceof Error ? err.message : 'Failed to rename file')
      }
    },
    [clearUntitled, closeRenameDialog, renameDialogFile]
  )

  return {
    renameDialogFileId,
    renameDialogFile,
    renameError,
    requestRenameForFile: setRenameDialogFileId,
    closeRenameDialog,
    handleRenameConfirm
  }
}
