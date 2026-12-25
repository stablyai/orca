import { fileExplorerOwnerReadOnly } from '../tree/file-explorer-types'
import { useCallback, type RefObject } from 'react'
import { toast } from 'sonner'
import { basename, dirname, joinPath } from '@/lib/path'
import { executeOpenEditorPathMove } from '@/lib/editor/file-operations/execute-open-editor-path-move'
import { holdFileExplorerFocus } from './hold-file-explorer-focus'
import { commitFileExplorerOp, getFileExplorerHistoryMark } from './fileExplorerUndoRedo'
import type { FileExplorerOperationOwner } from '../tree/file-explorer-types'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import { translate } from '@/i18n/i18n'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'

type UseFileExplorerMoveDropParams = {
  worktreePath: string | null
  activeWorktreeId: string | null
  refreshDir: (dirPath: string) => Promise<void>
  getOperationOwnerForPath: (path: string) => FileExplorerOperationOwner | undefined
  setDropTargetDir: (dir: string | null) => void
  treeRef: RefObject<HTMLElement | null>
}

export function useFileExplorerMoveDrop({
  worktreePath,
  activeWorktreeId,
  refreshDir,
  getOperationOwnerForPath,
  setDropTargetDir,
  treeRef
}: UseFileExplorerMoveDropParams): (sourcePath: string, destDir: string) => void {
  return useCallback(
    (sourcePath: string, destDir: string) => {
      if (
        !worktreePath ||
        !activeWorktreeId ||
        fileExplorerOwnerReadOnly(getOperationOwnerForPath(sourcePath))
      ) {
        return
      }
      const fileName = basename(sourcePath),
        sourceDir = dirname(sourcePath)

      setDropTargetDir(null)

      if (sourceDir === destDir) {
        return
      }
      if (
        destDir === sourcePath ||
        destDir.startsWith(`${sourcePath}/`) ||
        destDir.startsWith(`${sourcePath}\\`)
      ) {
        return
      }

      const newPath = joinPath(destDir, fileName)
      const operationOwner = getOperationOwnerForPath(sourcePath)

      const run = async (): Promise<void> => {
        const historyMark = getFileExplorerHistoryMark()
        const settleFocus = holdFileExplorerFocus(treeRef)
        try {
          const operationGuard = captureFileExplorerOperationGuard(activeWorktreeId, operationOwner)
          const operationRoute = operationGuard.route
          const fileContext = {
            target: operationRoute.target,
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId: operationRoute.connectionId,
            expectedExecutionHostId: operationRoute.expectedExecutionHostId,
            expectedSshTargetId: operationRoute.expectedSshTargetId,
            expectedSshConnectionGeneration: operationRoute.expectedSshConnectionGeneration
          }
          operationGuard.assertCurrent()
          await executeOpenEditorPathMove({
            context: fileContext,
            fromPath: sourcePath,
            toPath: newPath,
            worktreeId: activeWorktreeId,
            worktreePath
          })
          commitFileExplorerOp(historyMark, {
            undo: async () => {
              operationGuard.assertCurrent()
              await executeOpenEditorPathMove({
                context: fileContext,
                fromPath: newPath,
                toPath: sourcePath,
                worktreeId: activeWorktreeId,
                worktreePath
              })
              await Promise.all([refreshDir(destDir), refreshDir(sourceDir)])
            },
            redo: async () => {
              operationGuard.assertCurrent()
              await executeOpenEditorPathMove({
                context: fileContext,
                fromPath: sourcePath,
                toPath: newPath,
                worktreeId: activeWorktreeId,
                worktreePath
              })
              await Promise.all([refreshDir(sourceDir), refreshDir(destDir)])
            }
          })
        } catch (err) {
          toast.error(
            stripIpcInvokeWrapper(
              err,
              translate('components.toastFallbacks.fileMoveFailed', "Failed to move '{{name}}'.", {
                name: fileName
              })
            )
          )
          settleFocus(false)
          return
        }
        await Promise.all([refreshDir(sourceDir), refreshDir(destDir)])
        settleFocus(true)
      }
      void run()
    },
    [
      worktreePath,
      activeWorktreeId,
      refreshDir,
      getOperationOwnerForPath,
      setDropTargetDir,
      treeRef
    ]
  )
}
