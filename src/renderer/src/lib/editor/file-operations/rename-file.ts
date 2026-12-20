import { toast } from 'sonner'
import { basename, dirname, joinPath } from '@/lib/path'
import { beginFileExplorerMove } from '@/components/right-sidebar/file-explorer/mutations/fileExplorerUndoRedo'
import { executeOpenEditorPathMove } from '@/lib/editor/file-operations/execute-open-editor-path-move'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/components/right-sidebar/file-explorer/navigation/file-explorer-operation-owner'
import type { FileExplorerOperationOwner } from '@/components/right-sidebar/file-explorer/tree/file-explorer-types'
import { translate } from '@/i18n/i18n'

/** Strip ipcRenderer.invoke’s remote-method wrapper so toasts show the underlying error. */
export function extractIpcErrorMessage(err: unknown, fallback: string): string {
  if (!(err instanceof Error)) {
    return fallback
  }
  const match = err.message.match(/Error invoking remote method '[^']*': (?:Error: )?(.+)/)
  return match ? match[1] : err.message
}

type RenameFileArgs = {
  oldPath: string
  /** A changed name from renamedFileName. */
  newName: string
  worktreeId: string
  worktreePath: string
  operationOwner?: FileExplorerOperationOwner
  refreshDir?: (dirPath: string) => Promise<void>
  /** The file is an open user-named document, so the rename (and its Undo) may go anywhere. */
  documentScoped?: boolean
}

/** Share explorer/editor rename transactions, undo/redo and unwrapped IPC errors; the move coordinator owns quiesce/rename/rekey. */
export async function renameFileOnDisk(args: RenameFileArgs): Promise<void> {
  const { oldPath, newName, worktreeId, worktreePath, refreshDir } = args
  const parentDir = dirname(oldPath)
  const newPath = joinPath(parentDir, newName)
  const history = beginFileExplorerMove(oldPath, newPath, worktreeId)

  try {
    const operationGuard = captureFileExplorerOperationGuard(
      worktreeId,
      args.operationOwner ?? getFileExplorerOperationOwner(worktreeId)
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
    if (history.pending) {
      await history.pending
    }
    operationGuard.assertCurrent()
    await executeOpenEditorPathMove({
      beginRename: history.beginRename,
      context: fileContext,
      fromPath: oldPath,
      toPath: newPath,
      worktreeId,
      worktreePath,
      documentScoped: args.documentScoped
    })
    history.commit({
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
      extractIpcErrorMessage(
        err,
        translate('components.toastFallbacks.fileRenameFailed', "Failed to rename '{{name}}'.", {
          name: basename(oldPath)
        })
      )
    )
  }
  if (refreshDir) {
    await refreshDir(parentDir)
  }
}
