import { toast } from 'sonner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { basename, dirname, joinPath } from '@/lib/path'
import {
  commitFileExplorerOp,
  startFileExplorerOp
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import { executeOpenEditorPathMove } from '@/lib/editor/file-operations/execute-open-editor-path-move'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import { translate } from '@/i18n/i18n'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'

type RenameFileArgs = {
  oldPath: string
  /** A changed name from renamedFileName. */
  newName: string
  worktreeId: string
  worktreePath: string
  operationOwner?: FileExplorerOperationOwner
  hostId?: ExecutionHostId
  refreshDir?: (dirPath: string) => Promise<void>
  /** The file is an open user-named document, so the rename (and its Undo) may go anywhere. */
  documentScoped?: boolean
}

/** Share explorer/editor rename transactions, undo/redo and unwrapped IPC errors; the move coordinator owns quiesce/rename/rekey. */
export async function renameFileOnDisk(args: RenameFileArgs): Promise<void> {
  const { oldPath, newName, worktreeId, worktreePath, refreshDir } = args
  const parentDir = dirname(oldPath)
  const newPath = joinPath(parentDir, newName)
  const started = startFileExplorerOp()

  try {
    const operationGuard = captureFileExplorerOperationGuard(
      worktreeId,
      args.operationOwner ?? getFileExplorerOperationOwner(worktreeId, args.hostId),
      args.hostId
    )
    const operationRoute = operationGuard.route
    const fileContext = {
      target: operationRoute.target,
      worktreeId,
      worktreePath,
      connectionId: operationRoute.connectionId,
      expectedExecutionHostId: operationRoute.expectedExecutionHostId,
      expectedSshTargetId: operationRoute.expectedSshTargetId,
      expectedSshConnectionGeneration: operationRoute.expectedSshConnectionGeneration
    }
    operationGuard.assertCurrent()
    await executeOpenEditorPathMove({
      context: fileContext,
      fromPath: oldPath,
      toPath: newPath,
      worktreeId,
      worktreePath,
      documentScoped: args.documentScoped
    })
    commitFileExplorerOp(started, {
      undo: async () => {
        operationGuard.assertCurrent()
        await executeOpenEditorPathMove({
          context: fileContext,
          fromPath: newPath,
          toPath: oldPath,
          worktreeId,
          worktreePath,
          documentScoped: args.documentScoped
        })
        if (refreshDir) {
          await refreshDir(parentDir)
        }
      },
      redo: async () => {
        operationGuard.assertCurrent()
        await executeOpenEditorPathMove({
          context: fileContext,
          fromPath: oldPath,
          toPath: newPath,
          worktreeId,
          worktreePath,
          documentScoped: args.documentScoped
        })
        if (refreshDir) {
          await refreshDir(parentDir)
        }
      }
    })
  } catch (err) {
    toast.error(
      stripIpcInvokeWrapper(
        err,
        translate('components.toastFallbacks.fileRenameFailed', "Failed to rename '{{name}}'.", {
          name: basename(oldPath)
        })
      )
    )
  } finally {
    started.end()
  }
  if (refreshDir) {
    await refreshDir(parentDir)
  }
}
