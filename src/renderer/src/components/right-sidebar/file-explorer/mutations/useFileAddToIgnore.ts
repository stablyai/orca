import { useCallback } from 'react'
import { toast } from 'sonner'
import { joinPath } from '@/lib/path'
import { translate } from '@/i18n/i18n'
import { runtimePathExists } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { writeRuntimeFile } from '@/runtime/files/mutations/runtime-file-mutation-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { refreshWorktreeCopyStatus } from '../../source-control/branches/workspace-branch-switch-status'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'
import { appendIgnorePatterns, type IgnoreFileEntry } from './file-explorer-ignore-file'

type UseFileAddToIgnoreParams = {
  activeWorktreeId: string | null
  worktreePath: string | null
  refreshDir: (dirPath: string) => Promise<void>
}

/** Appends each node's pattern to the entry's root ignore file, creating the file when missing. */
export function useFileAddToIgnore({
  activeWorktreeId,
  worktreePath,
  refreshDir
}: UseFileAddToIgnoreParams): (nodes: TreeNode[], entry: IgnoreFileEntry) => void {
  return useCallback(
    (nodes: TreeNode[], entry: IgnoreFileEntry) => {
      if (!activeWorktreeId || !worktreePath || nodes.length === 0) {
        return
      }
      const ignoreFilePath = joinPath(worktreePath, entry.fileName)
      const run = async (): Promise<void> => {
        try {
          const { route, assertCurrent } = captureFileExplorerOperationGuard(
            activeWorktreeId,
            nodes[0].operationOwner
          )
          const context = { ...route, worktreeId: activeWorktreeId, worktreePath }
          const exists = await runtimePathExists(context, ignoreFilePath)
          const current = exists
            ? (
                await readRuntimeFileContent({
                  target: route.target,
                  filePath: ignoreFilePath,
                  worktreeId: activeWorktreeId,
                  connectionId: route.connectionId
                })
              ).content
            : ''
          const { content, added } = appendIgnorePatterns(current, nodes.map(entry.pattern))
          if (added.length === 0) {
            toast.info(
              translate('fileExplorer.addToIgnore.alreadyPresent', 'Already in {{file}}', {
                file: entry.fileName
              })
            )
            return
          }
          assertCurrent()
          await writeRuntimeFile(context, ignoreFilePath, content)
          if (!exists) {
            await refreshDir(worktreePath)
          }
          if (entry.refreshGitStatus) {
            refreshWorktreeCopyStatus(activeWorktreeId, LOCAL_EXECUTION_HOST_ID, worktreePath)
          }
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : translate('fileExplorer.addToIgnore.failed', 'Could not update {{file}}', {
                  file: entry.fileName
                })
          )
        }
      }
      void run()
    },
    [activeWorktreeId, worktreePath, refreshDir]
  )
}
