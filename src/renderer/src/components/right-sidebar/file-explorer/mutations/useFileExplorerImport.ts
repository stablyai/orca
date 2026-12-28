import { fileExplorerOwnerReadOnly } from '@/lib/files/explorer/file-explorer-types'
import { getRelativePathInsideRoot } from '@/lib/path'
import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { importExternalPathsToRuntime } from '@/runtime/files/imports/runtime-file-import-client'
import { useTranslate } from '@/i18n/use-translate'
import {
  createOsFileDropSequence,
  enqueueOsFileDropTask,
  useOsFileDropOwner
} from '@/lib/files/drop/use-os-file-drop-owner'
import { getNativeFileDropRejectionMessage } from '@/lib/files/drop/native-file-drop-rejection-message'
import {
  describeSharedDropFailureReason,
  describeSharedDropSkipReason
} from '@/lib/files/drop/drop-skip-reason-copy'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import {
  captureFileExplorerOperationGuard,
  type FileExplorerOperationGuard
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  holdBrowserAttachmentFiles,
  releaseBrowserAttachmentFiles
} from '@/lib/files/drop/browser-attachment-files'
import {
  createRejectedNativeFileDropPayload,
  NATIVE_FILE_DROP_MAX_PATHS
} from '#shared/file-import/native-file-drop'
import type { PreparedDroppedPaths } from '#shared/file-import/native-file-drop-preparation'
import {
  dropFileExplorerHistoryThrough,
  getFileExplorerHistoryMark
} from '@/lib/files/explorer/fileExplorerUndoRedo'

const FILE_EXPLORER_DROP_DIR_ATTRIBUTE = 'data-file-explorer-drop-dir'

type UseFileExplorerImportParams = {
  worktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  refreshDir: (dirPath: string) => Promise<void>
  setSelectedPath: (path: string | null) => void
  operationOwner?: FileExplorerOperationOwner
}

type FileExplorerDropDestination =
  | {
      worktreeId: string
      worktreePath: string
      destinationDir: string
      guard: FileExplorerOperationGuard
      historyMark: number
    }
  | { error: unknown }

export type FileExplorerImport = {
  dropOwnerRef: (root: HTMLElement | null) => void
  /** Web client only: uploads files picked in the browser into `destinationDir`. */
  uploadBrowserFiles: (destinationDir: string, files: readonly File[]) => void
}

function readDropDir(root: HTMLElement | null, target: EventTarget | null): string | null {
  const row =
    target instanceof Element ? target.closest(`[${FILE_EXPLORER_DROP_DIR_ATTRIBUTE}]`) : null
  return row && root?.contains(row) ? row.getAttribute(FILE_EXPLORER_DROP_DIR_ATTRIBUTE) : null
}

export function useFileExplorerImport({
  worktreeId,
  worktreePath,
  displayRootPath = worktreePath,
  refreshDir,
  setSelectedPath,
  operationOwner
}: UseFileExplorerImportParams): FileExplorerImport {
  const t = useTranslate()
  const rootRef = useRef<HTMLElement | null>(null)
  const [sequence] = useState(createOsFileDropSequence)
  // Read committed scope after import so speculative navigation cannot select into the wrong workspace.
  const shownRef = useRef({ worktreeId, displayRootPath })
  useLayoutEffect(() => {
    shownRef.current = { worktreeId, displayRootPath }
  }, [worktreeId, displayRootPath])
  const acceptDir = (dir: string | null): string | null => {
    // Hidden/search files views have no worktreePath; a read-only folder takes no files.
    if (
      !worktreeId ||
      !worktreePath ||
      !displayRootPath ||
      fileExplorerOwnerReadOnly(operationOwner)
    ) {
      return null
    }
    const target = dir ?? displayRootPath
    return getRelativePathInsideRoot(target, displayRootPath) === null ? null : target
  }
  const resolveDropDir = (event: DragEvent): string | null =>
    acceptDir(readDropDir(rootRef.current, event.target))
  const captureDestination = (
    destinationDir: string | null
  ): FileExplorerDropDestination | null => {
    if (!destinationDir || !worktreeId || !worktreePath) {
      return null
    }
    try {
      const guard = captureFileExplorerOperationGuard(worktreeId, operationOwner)
      const historyMark = getFileExplorerHistoryMark()
      return { worktreeId, worktreePath, destinationDir, guard, historyMark }
    } catch (error) {
      return { error }
    }
  }

  const importPrepared = async (
    prepared: PreparedDroppedPaths,
    destination: FileExplorerDropDestination | null | undefined
  ): Promise<void> => {
    for (const failure of prepared.failures) {
      const message = getNativeFileDropRejectionMessage(failure)
      toast.error(message.title, { description: message.description })
    }
    if (!destination || prepared.paths.length === 0) {
      if (prepared.paths.length > 0) {
        console.warn('[file-explorer] drop discarded: no folder took it')
        releaseBrowserAttachmentFiles(prepared.paths)
      }
      return
    }
    try {
      const reportImportError = (err: unknown): void => {
        console.warn('[file-explorer] drop import failed', err)
        toast.error(
          extractIpcErrorMessage(
            err,
            t(
              'auto.components.right.sidebar.useFileExplorerImport.importFailed',
              'Failed to import files.'
            )
          )
        )
      }
      if ('error' in destination) {
        reportImportError(destination.error)
        return
      }
      try {
        const { destinationDir, guard } = destination
        guard.assertCurrent()
        const { results } = await importExternalPathsToRuntime(
          {
            target: guard.route.target,
            worktreeId: destination.worktreeId,
            worktreePath: destination.worktreePath,
            connectionId: guard.route.connectionId,
            expectedExecutionHostId: guard.route.expectedExecutionHostId,
            expectedSshTargetId: guard.route.expectedSshTargetId,
            expectedSshConnectionGeneration: guard.route.expectedSshConnectionGeneration
          },
          prepared.paths,
          destinationDir,
          { assertCurrent: guard.assertCurrent, wake: true }
        )

        const imported = results.filter((r) => r.status === 'imported')
        if (imported.length > 0) {
          dropFileExplorerHistoryThrough(destination.historyMark)
        }

        await refreshDir(destinationDir)

        // Select the first import without full reveal; watcher refreshes could otherwise move the viewport away from the drop.
        const skipped = results.filter((r) => r.status === 'skipped')
        const failed = results.filter((r) => r.status === 'failed')

        const shown = shownRef.current
        if (
          imported.length > 0 &&
          shown.worktreeId === destination.worktreeId &&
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
        reportImportError(err)
      }
    } finally {
      releaseBrowserAttachmentFiles(prepared.paths)
    }
  }

  const dropOwnerRef = useOsFileDropOwner<FileExplorerDropDestination | null>(rootRef, {
    consumer: 'main-reader',
    sequence,
    acceptsBrowserFiles: isWebClientLocation(),
    acceptsBrowserFolders: true,
    canAccept: (event) => resolveDropDir(event) !== null,
    captureDestination: (event) => captureDestination(resolveDropDir(event)),
    onDrop: (prepared, { destination }) => importPrepared(prepared, destination)
  })

  const uploadBrowserFiles = (destinationDir: string, files: readonly File[]): void => {
    if (files.length === 0) {
      return
    }
    const destination = captureDestination(acceptDir(destinationDir))
    const prepared: PreparedDroppedPaths =
      files.length > NATIVE_FILE_DROP_MAX_PATHS
        ? {
            paths: [],
            failures: [
              createRejectedNativeFileDropPayload({
                status: 'rejected',
                reason: 'too-many-paths',
                pathCount: files.length,
                byteLength: 0
              })
            ]
          }
        : { paths: holdBrowserAttachmentFiles(files), failures: [] }
    // Share the drop queue so a picked upload never interleaves with a dropped one.
    void enqueueOsFileDropTask(sequence, () =>
      importPrepared(prepared, destination).catch((error: unknown) =>
        console.error('[file-explorer] upload failed', error)
      )
    )
  }

  return { dropOwnerRef, uploadBrowserFiles }
}
