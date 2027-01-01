import { fileExplorerOwnerReadOnly } from '@/lib/files/explorer/file-explorer-types'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { basename, dirname, joinPath } from '@/lib/path'
import { executeOpenEditorPathMove } from '@/lib/editor/file-operations/execute-open-editor-path-move'
import { awaitUndoAfterFileOperation } from './undo-after-file-operation'
import {
  commitFileExplorerOp,
  startFileExplorerOp
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import { captureFileExplorerOperationGuard } from '@/lib/files/explorer/file-explorer-operation-owner'
import { translate } from '@/i18n/i18n'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import { useFileExplorerWorkspaceScope } from '../panel/file-explorer-workspace-context'

type UseFileExplorerMoveDropParams = {
  worktreePath: string | null
  activeWorktreeId: string | null
  refreshDir: (dirPath: string) => Promise<void>
  getOperationOwnerForPath: (path: string) => FileExplorerOperationOwner | undefined
  setDropTargetDir: (dir: string | null) => void
}

export function useFileExplorerMoveDrop({
  worktreePath,
  activeWorktreeId,
  refreshDir,
  getOperationOwnerForPath,
  setDropTargetDir
}: UseFileExplorerMoveDropParams): (sourcePath: string, destDir: string) => void {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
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

      const started = startFileExplorerOp()
      awaitUndoAfterFileOperation()
      const run = async (): Promise<void> => {
        try {
          const operationGuard = captureFileExplorerOperationGuard(
            activeWorktreeId,
            operationOwner,
            scopedHostId
          )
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
          commitFileExplorerOp(started, {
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
          started.end()
        } catch (err) {
          started.end()
          toast.error(
            stripIpcInvokeWrapper(
              err,
              translate('components.toastFallbacks.fileMoveFailed', "Failed to move '{{name}}'.", {
                name: fileName
              })
            )
          )
          return
        }
        await Promise.all([refreshDir(sourceDir), refreshDir(destDir)])
      }
      void run()
    },
    [
      worktreePath,
      activeWorktreeId,
      refreshDir,
      getOperationOwnerForPath,
      setDropTargetDir,
      scopedHostId
    ]
  )
}
