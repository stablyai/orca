import { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { basename, dirname, getRelativePathInsideRoot } from '@/lib/path'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { deleteRuntimePath } from '@/runtime/files/mutations/runtime-file-mutation-client'
import type { FileExplorerOperationOwner, TreeNode } from '../tree/file-explorer-types'
import {
  captureFileExplorerOperationGuard,
  type FileExplorerOperationGuard
} from '../navigation/file-explorer-operation-owner'
import { commitFileExplorerOp } from './fileExplorerUndoRedo'
import { deleteWithPermanentFallback } from './file-explorer-trash-fallback'
import { runFileExplorerExternalImport } from './file-explorer-import-executor'
import type { ImportItemResult } from '../../../../../../shared/file-import/filesystem-import-result'

type ImportedPasteItem = Extract<ImportItemResult, { status: 'imported' }>

type UseFileExplorerPasteParams = {
  worktreeId: string | null
  worktreePath: string | null
  displayRootPath: string | null
  selectedNode: TreeNode | null
  refreshDir: (dirPath: string) => Promise<void>
  setSelectedPath: (path: string | null) => void
  operationOwner?: FileExplorerOperationOwner
}

type UseFileExplorerPasteResult = {
  /** Paste the clipboard contents into an explicit directory (row menu targets). */
  pasteInto: (destinationDir: string) => Promise<void>
  /** Paste into the directory resolved from the current selection (shortcut only; the background menu targets the displayed root). */
  pasteFromClipboard: () => void
  /** False on the web client, where no OS clipboard file access exists. */
  canPasteUI: boolean
}

/** Resolve the paste target: selected directory → itself, selected file → its parent, nothing → the displayed root. Null when no root is shown. */
export function resolvePasteDestination(
  selectedNode: TreeNode | null,
  displayRootPath: string | null
): string | null {
  if (!displayRootPath) {
    return null
  }
  if (!selectedNode) {
    return displayRootPath
  }
  return selectedNode.isDirectory ? selectedNode.path : dirname(selectedNode.path)
}

type PasteUndoContext = {
  worktreeId: string
  worktreePath: string
  destinationDir: string
  guard: FileExplorerOperationGuard
  refreshDir: (dirPath: string) => Promise<void>
  isRemote: boolean
  isWindows: boolean
  confirm: ReturnType<typeof useConfirmationDialog>
  t: Translate
}

/**
 * Register the paste undo/redo op: undo removes the imported entries through the
 * explorer delete semantics, redo re-imports while the sources still exist.
 * Redo re-runs deconflict, so the deletable set tracks the latest import, not the first.
 * The replay set only holds sources the undo actually deleted, so cancelled deletions
 * and never-imported sources never come back as duplicates.
 */
function registerPasteUndoOp(results: ImportItemResult[], context: PasteUndoContext): void {
  let currentImported = results.filter((r): r is ImportedPasteItem => r.status === 'imported')
  if (currentImported.length === 0) {
    return
  }
  let redoableSources = currentImported.map((r) => r.sourcePath)
  const buildFileContext = () => {
    const route = context.guard.assertCurrent()
    return {
      target: route.target,
      worktreeId: context.worktreeId,
      worktreePath: context.worktreePath,
      connectionId: route.connectionId,
      expectedExecutionHostId: route.expectedExecutionHostId,
      expectedSshTargetId: route.expectedSshTargetId,
      expectedSshConnectionGeneration: route.expectedSshConnectionGeneration
    }
  }
  commitFileExplorerOp({
    undo: async () => {
      const removedSources: string[] = []
      for (const item of currentImported) {
        // Null means the user cancelled the permanent fallback: the item stays on disk and out of the replay set.
        const deleted = await deleteWithPermanentFallback({
          name: basename(item.destPath),
          isRemote: context.isRemote,
          isWindows: context.isWindows,
          confirm: context.confirm,
          deletePath: (deleteOptions) =>
            deleteRuntimePath(
              buildFileContext(),
              item.destPath,
              item.kind === 'directory',
              deleteOptions
            ),
          beforePermanentDelete: () => context.guard.assertCurrent()
        })
        if (deleted !== null) {
          removedSources.push(item.sourcePath)
        }
      }
      redoableSources = removedSources
      await context.refreshDir(context.destinationDir)
    },
    redo: async () => {
      // Missing sources come back as skipped, so a lost temp image degrades to a silent no-op.
      const redoResults = await runFileExplorerExternalImport({
        worktreeId: context.worktreeId,
        worktreePath: context.worktreePath,
        destinationDir: context.destinationDir,
        guard: context.guard,
        sourcePaths: redoableSources,
        refreshDir: context.refreshDir,
        // History replay must not yank the user's current selection.
        setSelectedPath: () => {},
        getShown: () => ({ worktreeId: null, displayRootPath: null }),
        t: context.t
      })
      currentImported = redoResults.filter((r): r is ImportedPasteItem => r.status === 'imported')
      redoableSources = currentImported.map((r) => r.sourcePath)
    }
  })
}

export function useFileExplorerPaste({
  worktreeId,
  worktreePath,
  displayRootPath,
  selectedNode,
  refreshDir,
  setSelectedPath,
  operationOwner
}: UseFileExplorerPasteParams): UseFileExplorerPasteResult {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const isWindows = useMemo(() => navigator.userAgent.includes('Windows'), [])
  const isRemote = operationOwner?.kind !== 'local'
  // Read committed scope after the import so a workspace switch cannot select into the wrong tree.
  const shownRef = useRef({ worktreeId, displayRootPath, selectedNode })
  useLayoutEffect(() => {
    shownRef.current = { worktreeId, displayRootPath, selectedNode }
  }, [worktreeId, displayRootPath, selectedNode])

  const pasteInto = useCallback(
    async (destinationDir: string) => {
      // The web client has no OS clipboard file access; hidden/search views own no worktree path.
      if (isWebClientLocation() || !worktreeId || !worktreePath || !displayRootPath) {
        return
      }
      // Writes stay inside the displayed root, matching the OS drop acceptance rule.
      if (getRelativePathInsideRoot(destinationDir, displayRootPath) === null) {
        return
      }
      try {
        // One clipboard snapshot serves the whole paste: copied files plus the image probe.
        const content = await window.api.ui.readClipboardPasteContent({
          imageProbe: 'without-text'
        })
        let sourcePaths = content.filePaths
        if (
          sourcePaths.length === 0 &&
          (content.hasImage === true || content.imageProbeError !== undefined)
        ) {
          // No copied files: fall back to the clipboard bitmap saved as a temp image file.
          // A failed probe still tries the bitmap; only a confirmed picture-less clipboard skips it.
          const imageTempPath = await window.api.ui.saveClipboardImageAsTempFile()
          if (!imageTempPath) {
            return
          }
          sourcePaths = [imageTempPath]
        }
        if (sourcePaths.length === 0) {
          return
        }
        const guard = captureFileExplorerOperationGuard(worktreeId, operationOwner)
        const results = await runFileExplorerExternalImport({
          worktreeId,
          worktreePath,
          destinationDir,
          guard,
          sourcePaths,
          refreshDir,
          setSelectedPath,
          getShown: () => ({
            worktreeId: shownRef.current.worktreeId,
            displayRootPath: shownRef.current.displayRootPath
          }),
          t
        })
        // A paste whose shown scope switched away mid-import stays on disk but must not leave a stale undo entry.
        const stillShown =
          shownRef.current.worktreeId === worktreeId &&
          shownRef.current.displayRootPath === displayRootPath
        if (stillShown) {
          registerPasteUndoOp(results, {
            worktreeId,
            worktreePath,
            destinationDir,
            guard,
            refreshDir,
            isRemote,
            isWindows,
            confirm,
            t
          })
        }
      } catch (error) {
        toast.error(
          extractIpcErrorMessage(
            error,
            t(
              'auto.components.right.sidebar.useFileExplorerImport.importFailed',
              'Failed to import files.'
            )
          )
        )
      }
    },
    [
      worktreeId,
      worktreePath,
      displayRootPath,
      refreshDir,
      setSelectedPath,
      operationOwner,
      isRemote,
      isWindows,
      confirm,
      t
    ]
  )

  const pasteFromClipboard = useCallback(() => {
    const destinationDir = resolvePasteDestination(
      shownRef.current.selectedNode,
      shownRef.current.displayRootPath
    )
    if (!destinationDir) {
      return
    }
    void pasteInto(destinationDir)
  }, [pasteInto])

  return { pasteInto, pasteFromClipboard, canPasteUI: !isWebClientLocation() }
}
