import { useCallback } from 'react'
import { toast } from 'sonner'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { basename, dirname, joinPath } from '@/lib/path'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { copyRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { captureFileExplorerOperationGuard } from '@/lib/files/explorer/file-explorer-operation-owner'
import { translate } from '@/i18n/i18n'
import { copyNameCandidate } from '#shared/file-import/import-copy-name'
import {
  dropFileExplorerHistoryThrough,
  getFileExplorerHistoryMark
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'

type UseFileDuplicateParams = {
  activeWorktreeId: string | null
  worktreePath: string | null
  refreshDir: (dirPath: string) => Promise<void>
  hostId?: ExecutionHostId
}

export function useFileDuplicate({
  activeWorktreeId,
  worktreePath,
  refreshDir,
  hostId
}: UseFileDuplicateParams): (node: TreeNode) => void {
  return useCallback(
    (node: TreeNode) => {
      if (node.isDirectory || !worktreePath) {
        return
      }
      const dir = dirname(node.path)
      const name = basename(node.path)

      const run = async (): Promise<void> => {
        const historyMark = getFileExplorerHistoryMark()
        const operationGuard = captureFileExplorerOperationGuard(
          activeWorktreeId,
          node.operationOwner,
          hostId
        )
        const context = {
          target: operationGuard.route.target,
          worktreeId: activeWorktreeId,
          worktreePath,
          connectionId: operationGuard.route.connectionId,
          expectedExecutionHostId: operationGuard.route.expectedExecutionHostId,
          expectedSshTargetId: operationGuard.route.expectedSshTargetId,
          expectedSshConnectionGeneration: operationGuard.route.expectedSshConnectionGeneration
        }
        // Find an available copy name; the exclusive copy below handles concurrent creation races.
        let n = 1
        let candidate = joinPath(dir, copyNameCandidate(name, n))
        while (await runtimePathExists(context, candidate)) {
          n += 1
          candidate = joinPath(dir, copyNameCandidate(name, n))
        }

        // Another process can claim the name after pathExists; retry exclusive-copy EEXIST failures with a bounded new-name search.
        const MAX_RETRIES = 10
        let retries = 0
        while (true) {
          try {
            operationGuard.assertCurrent()
            await copyRuntimePath(context, node.path, candidate)
            break
          } catch (err) {
            const isEexist =
              err instanceof Error &&
              (err.message.includes('EEXIST') || err.message.includes('already exists'))
            if (isEexist && retries < MAX_RETRIES) {
              n += 1
              candidate = joinPath(dir, copyNameCandidate(name, n))
              retries += 1
              continue
            }
            throw err
          }
        }

        dropFileExplorerHistoryThrough(historyMark)

        // Refresh failures must not report an already-successful copy as failed.
        try {
          await refreshDir(dir)
        } catch {}
      }
      run().catch((err: unknown) => {
        toast.error(
          stripIpcInvokeWrapper(
            err,
            translate(
              'components.toastFallbacks.fileDuplicateFailed',
              "Failed to duplicate '{{name}}'.",
              { name }
            )
          )
        )
      })
    },
    [activeWorktreeId, worktreePath, refreshDir, hostId]
  )
}
