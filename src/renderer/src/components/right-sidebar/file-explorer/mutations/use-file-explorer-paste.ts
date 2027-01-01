import {
  fileExplorerOwnerReadOnly,
  type FileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-types'
import { getRelativePathInsideRoot } from '@/lib/path'
import { useCallback, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import { useTranslate } from '@/i18n/use-translate'
import {
  describeSharedDropFailureReason,
  describeSharedDropSkipReason
} from '@/lib/files/drop/drop-skip-reason-copy'
import { captureFileExplorerOperationGuard } from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  dropFileExplorerHistoryThrough,
  getFileExplorerHistoryMark
} from '@/lib/files/explorer/fileExplorerUndoRedo'

type UseFileExplorerPasteParams = {
  worktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  refreshDir: (dirPath: string) => Promise<void>
  setSelectedPath: (path: string | null) => void
  operationOwner?: FileExplorerOperationOwner
}

/** Copies files on the OS clipboard into a shown folder, reusing the import pipeline's conflict naming. */
export function useFileExplorerPaste({
  worktreeId,
  worktreePath,
  displayRootPath = worktreePath,
  refreshDir,
  setSelectedPath,
  operationOwner
}: UseFileExplorerPasteParams): (destinationDir: string) => Promise<void> {
  const t = useTranslate()
  // Read committed scope after paste so speculative navigation cannot select into the wrong workspace.
  const shownRef = useRef({ worktreeId, displayRootPath })
  useLayoutEffect(() => {
    shownRef.current = { worktreeId, displayRootPath }
  }, [worktreeId, displayRootPath])

  return useCallback(
    async (destinationDir: string) => {
      // Hidden/search files views have no worktreePath; a read-only folder takes no files.
      if (
        !worktreeId ||
        !worktreePath ||
        !displayRootPath ||
        fileExplorerOwnerReadOnly(operationOwner) ||
        getRelativePathInsideRoot(destinationDir, displayRootPath) === null
      ) {
        return
      }
      const reportPasteError = (err: unknown): void => {
        console.warn('[file-explorer] paste failed', err)
        toast.error(
          extractIpcErrorMessage(
            err,
            t('components.toastFallbacks.filePasteFailed', 'Failed to paste files.')
          )
        )
      }
      try {
        const guard = captureFileExplorerOperationGuard(worktreeId, operationOwner)
        const historyMark = getFileExplorerHistoryMark()
        const { filePaths } = await window.api.ui.readClipboardPasteContent()
        if (filePaths.length === 0) {
          toast.info(t('fileExplorer.pasteNoFiles', 'No copied files to paste.'))
          return
        }
        guard.assertCurrent()
        const { results } = await importExternalPathsToRuntime(
          {
            target: guard.route.target,
            worktreeId,
            worktreePath,
            connectionId: guard.route.connectionId,
            expectedExecutionHostId: guard.route.expectedExecutionHostId,
            expectedSshTargetId: guard.route.expectedSshTargetId,
            expectedSshConnectionGeneration: guard.route.expectedSshConnectionGeneration
          },
          filePaths,
          destinationDir,
          { assertCurrent: guard.assertCurrent, wake: true }
        )

        const imported = results.filter((r) => r.status === 'imported')
        if (imported.length > 0) {
          dropFileExplorerHistoryThrough(historyMark)
        }

        await refreshDir(destinationDir)

        const skipped = results.filter((r) => r.status === 'skipped')
        const failed = results.filter((r) => r.status === 'failed')
        const shown = shownRef.current
        if (
          imported.length > 0 &&
          shown.worktreeId === worktreeId &&
          shown.displayRootPath &&
          getRelativePathInsideRoot(imported[0].destPath, shown.displayRootPath) !== null
        ) {
          setSelectedPath(imported[0].destPath)
        }

        if (skipped.length > 0) {
          toast.error(
            t(
              'auto.components.right.sidebar.useFileExplorerImport.importSkippedCount',
              'Skipped {{count}} files.',
              { count: skipped.length, defaultValue_one: 'Skipped {{count}} file.' }
            ),
            { description: describeSharedDropSkipReason(skipped) }
          )
        }
        if (failed.length > 0) {
          toast.error(
            t(
              'auto.components.right.sidebar.useFileExplorerImport.importFailedCount',
              'Failed to import {{count}} files.',
              { count: failed.length, defaultValue_one: 'Failed to import {{count}} file.' }
            ),
            { description: describeSharedDropFailureReason(failed) }
          )
        }
      } catch (err) {
        reportPasteError(err)
      }
    },
    [displayRootPath, operationOwner, refreshDir, setSelectedPath, t, worktreeId, worktreePath]
  )
}
