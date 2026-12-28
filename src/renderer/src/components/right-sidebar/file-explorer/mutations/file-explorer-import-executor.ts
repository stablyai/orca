import { toast } from 'sonner'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { getRelativePathInsideRoot } from '@/lib/path'
import { dropFileExplorerHistoryThrough } from '@/lib/files/explorer/fileExplorerUndoRedo'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import type { ImportItemResult } from '#shared/file-import/filesystem-import-result'
import type { Translate } from '@/i18n/use-translate'
import type { FileExplorerOperationGuard } from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  describeSharedDropFailureReason,
  describeSharedDropSkipReason
} from '@/lib/files/drop/drop-skip-reason-copy'

export type RunFileExplorerExternalImportArgs = {
  worktreeId: string
  worktreePath: string
  destinationDir: string
  guard: FileExplorerOperationGuard
  sourcePaths: string[]
  /** Drop-only: mark the undo history after imported files, as the drop flow always did. */
  historyMark?: number
  /** Wake the destination after importing (drops do; clipboard paste operates on a visible folder). */
  wake?: boolean
  /** Drop-only: console context when the import fails. */
  logContext?: string
  refreshDir: (dirPath: string) => Promise<void>
  setSelectedPath: (path: string | null) => void
  /** Read the committed scope after the import so a workspace switch cannot select into the wrong tree. */
  getShown: () => { worktreeId: string | null; displayRootPath: string | null }
  t: Translate
}

/**
 * Shared import flow for OS file drops and clipboard paste:
 * guard assertion → runtime import → destination refresh → first-import selection → failure toasts.
 * Returns the raw results so paste can register undo; drop callers ignore them.
 */
export async function runFileExplorerExternalImport({
  worktreeId,
  worktreePath,
  destinationDir,
  guard,
  sourcePaths,
  historyMark,
  wake,
  logContext,
  refreshDir,
  setSelectedPath,
  getShown,
  t
}: RunFileExplorerExternalImportArgs): Promise<ImportItemResult[]> {
  try {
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
      sourcePaths,
      destinationDir,
      { assertCurrent: guard.assertCurrent, ...(wake ? { wake: true } : {}) }
    )
    const imported = results.filter((r) => r.status === 'imported')
    if (imported.length > 0 && historyMark !== undefined) {
      dropFileExplorerHistoryThrough(historyMark)
    }

    await refreshDir(destinationDir)

    // Select the first import without full reveal; watcher refreshes could otherwise move the viewport away from the drop.
    const skipped = results.filter((r) => r.status === 'skipped')
    const failed = results.filter((r) => r.status === 'failed')

    const shown = getShown()
    if (
      imported.length > 0 &&
      shown.worktreeId === worktreeId &&
      getRelativePathInsideRoot(imported[0].destPath, shown.displayRootPath) !== null
    ) {
      setSelectedPath(imported[0].destPath)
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
    } else if (skipped.length > 0 && imported.length === 0) {
      toast.error(
        t(
          'auto.components.right.sidebar.useFileExplorerImport.importSkippedCount',
          'Skipped {{count}} files.',
          { count: skipped.length, defaultValue_one: 'Skipped {{count}} file.' }
        ),
        { description: describeSharedDropSkipReason(skipped) }
      )
    }

    return results
  } catch (err) {
    if (logContext) {
      console.warn(logContext, err)
    }
    toast.error(
      extractIpcErrorMessage(
        err,
        t(
          'auto.components.right.sidebar.useFileExplorerImport.importFailed',
          'Failed to import files.'
        )
      )
    )
    return []
  }
}
