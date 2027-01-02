import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { dirname } from '@/lib/path'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  remainingDeletionSelection,
  runBatchDeletion,
  selectDeletionRoots
} from './file-explorer-batch-deletion'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { captureFileExplorerOperationGuard } from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  getFileExplorerDeletionEditors,
  settleDeletionEditors
} from './file-explorer-deletion-editors'
import {
  confirmPermanentDelete,
  fileDeleteFailedMessage,
  getFileDeleteErrorMessage,
  isLocalDeleteNode,
  isWslDeleteNode,
  mixedBatchDeleteDescription,
  needsRemoteDeleteConfirmation,
  permanentBatchDeleteDescription
} from './file-explorer-delete-classification'
import {
  commitFileExplorerOp,
  dropFileExplorerHistoryThrough,
  startFileExplorerOp,
  type StartedFileExplorerOp
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import {
  deleteRuntimePath,
  writeRuntimeFile
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  assertFileWriteApplied,
  missingOrIdenticalPrecondition
} from '#shared/file-write/file-write-disk-precondition'
import {
  awaitUndoAfterFileOperation,
  useFileOperationConfirmation
} from './undo-after-file-operation'
import { deleteWithPermanentFallback } from './file-explorer-trash-fallback'
import {
  assertRestoredFileUnchanged,
  readDeleteUndoSnapshot
} from './file-explorer-delete-undo-snapshot'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import { getRelativePathInsideWorktree } from '@/runtime/files/runtime-file-routing'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

type UseFileDeletionParams = {
  activeWorktreeId: string | null
  closeFile: (fileId: string, opts?: { pinConfirmed?: boolean }) => void
  refreshDir: (dirPath: string) => Promise<void>
  setSelectedPaths: (paths: Set<string>) => void
  isWindows: boolean
}

type RunDeleteOptions = {
  started: StartedFileExplorerOp
  /** Undo need not wait for the refresh after the last delete. */
  onRecorded?: () => void
  /** The batch's one question was answered, or it had nothing to ask about. */
  skipConfirmation?: 'confirmed' | 'not-needed'
  returnFocus?: () => void
}

type UseFileDeletionResult = {
  deleteShortcutLabel: string
  requestDelete: (node: TreeNode, returnFocus?: () => void) => Promise<void>
  /** Settles once the delete finished, failed or was cancelled. */
  requestDeleteAll: (nodes: TreeNode[], returnFocus?: () => void) => Promise<void>
}

export function useFileDeletion({
  activeWorktreeId,
  closeFile,
  refreshDir,
  setSelectedPaths,
  isWindows
}: UseFileDeletionParams): UseFileDeletionResult {
  const confirmOperation = useFileOperationConfirmation()
  const workspaceHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const deleteShortcutLabel = useShortcutLabel('fileExplorer.delete')
  // Deduplicate in-flight deletes per path without rerendering.
  const inFlightRef = useRef<Set<string>>(new Set())

  const runDelete = useCallback(
    async (node: TreeNode, options: RunDeleteOptions): Promise<boolean> => {
      if (inFlightRef.current.has(node.path)) {
        return false
      }
      inFlightRef.current.add(node.path)
      const confirm: ConfirmationDialogContextValue = (question) =>
        confirmOperation({ ...question, returnFocus: options.returnFocus })

      // Unresolved owners use remote copy and fail closed below; they must never reach local filesystem authorization.
      const isRemote = node.operationOwner?.kind !== 'local'

      return runWithFinally(
        async () => {
          try {
            const operationGuard = captureFileExplorerOperationGuard(
              activeWorktreeId,
              node.operationOwner
            )
            // Remote deletes bypass Trash and may be unrecoverable; batches confirm once up front.
            const isWslDelete =
              options.skipConfirmation !== 'not-needed' && isWslDeleteNode(node, isWindows)
            if ((isRemote || isWslDelete) && !options.skipConfirmation) {
              const confirmed = await confirmPermanentDelete(confirm, node, isWslDelete)
              if (!confirmed) {
                return false
              }
            }

            const operationRoute = operationGuard.assertCurrent()
            // Each target can gain unsaved edits while confirmation or earlier deletes wait.
            const filesToClose = getFileExplorerDeletionEditors(
              useAppStore.getState(),
              node.path,
              operationRoute
            )
            // Before the snapshot, so it and the Trash hold the saved text.
            await settleDeletionEditors(filesToClose)

            // Confirmation/autosave may outlive reconnects; require the row’s original owner generation.
            operationGuard.assertCurrent()
            // Read after the waits: in a folder moved meanwhile, the relative path names another file.
            const worktree = activeWorktreeId
              ? useAppStore
                  .getState()
                  .getKnownWorktreeById(activeWorktreeId, workspaceHostId ?? undefined)
              : null
            const fileContext = {
              target: operationRoute.target,
              worktreeId: activeWorktreeId,
              worktreePath: worktree?.path ?? null,
              connectionId: operationRoute.connectionId,
              expectedExecutionHostId: operationRoute.expectedExecutionHostId,
              expectedSshTargetId: operationRoute.expectedSshTargetId,
              expectedSshConnectionGeneration: operationRoute.expectedSshConnectionGeneration
            }

            const parentDir = dirname(node.path)
            // The folder's root can move while a dialog waits; read the same file that is deleted.
            const snapshotFile = {
              ...node,
              relativePath:
                getRelativePathInsideWorktree(fileContext.worktreePath, node.path) ??
                node.relativePath
            }
            // Snapshot before deletion, but record undo only after success to avoid poisoning the stack.
            // A link's read returns its target's text; writing that back would replace the link with a copy.
            const undoSnapshot =
              node.isDirectory || node.isSymlink
                ? null
                : await readDeleteUndoSnapshot(fileContext, snapshotFile)

            operationGuard.assertCurrent()
            const deletion = await deleteWithPermanentFallback({
              name: node.name,
              isRemote,
              isWindows,
              confirmedPermanent: isWslDelete,
              confirm,
              deletePath: (deleteOptions) =>
                deleteRuntimePath(fileContext, node.path, node.isDirectory, deleteOptions),
              beforePermanentDelete: () => operationGuard.assertCurrent()
            })
            if (!deletion) {
              return false
            }
            const { permanent } = deletion

            if (undoSnapshot) {
              const currentContext = (): RuntimeFileOperationArgs => {
                const currentRoute = operationGuard.assertCurrent()
                return {
                  ...fileContext,
                  target: currentRoute.target,
                  connectionId: currentRoute.connectionId
                }
              }
              commitFileExplorerOp(options.started, {
                undo: async () => {
                  // Undo must not overwrite a path recreated since deletion.
                  assertFileWriteApplied(
                    await writeRuntimeFile(
                      currentContext(),
                      node.path,
                      undoSnapshot.content,
                      undefined,
                      missingOrIdenticalPrecondition(undoSnapshot.content, undoSnapshot.mode)
                    )
                  )
                  await refreshDir(parentDir)
                },
                redo: async () => {
                  const editors = getFileExplorerDeletionEditors(
                    useAppStore.getState(),
                    node.path,
                    operationGuard.assertCurrent()
                  )
                  await settleDeletionEditors(editors)
                  await assertRestoredFileUnchanged(currentContext(), snapshotFile, undoSnapshot)
                  await deleteRuntimePath(currentContext(), node.path, node.isDirectory, {
                    permanent
                  })
                  for (const file of editors) {
                    closeFile(file.id, { pinConfirmed: true })
                  }
                  await refreshDir(parentDir)
                }
              })
            } else {
              dropFileExplorerHistoryThrough(options.started.historyMark)
            }
            options.onRecorded?.()

            for (const file of filesToClose) {
              closeFile(file.id, { pinConfirmed: true })
            }

            if (activeWorktreeId) {
              appStoreActions.collapseDirSubtree(activeWorktreeId, node.path)
            }

            // Refresh only the parent to preserve scroll position and avoid redundant full-tree reloads.
            await refreshDir(dirname(node.path))

            return true
          } catch (error) {
            toast.error(
              getFileDeleteErrorMessage(error) ||
                fileDeleteFailedMessage(node.name, isRemote, isWindows)
            )
            return false
          }
        },
        () => {
          inFlightRef.current.delete(node.path)
        }
      )
    },
    [activeWorktreeId, closeFile, confirmOperation, isWindows, refreshDir, workspaceHostId]
  )

  const requestDelete = useCallback(
    (node: TreeNode, returnFocus?: () => void): Promise<void> => {
      const started = startFileExplorerOp()
      awaitUndoAfterFileOperation()
      setSelectedPaths(new Set([node.path]))
      return runDelete(node, { started, onRecorded: started.end, returnFocus })
        .then((deleted) => {
          if (deleted) {
            setSelectedPaths(new Set())
          }
        })
        .finally(started.end)
    },
    [runDelete, setSelectedPaths]
  )

  const requestDeleteAll = useCallback(
    async (nodes: TreeNode[], returnFocus?: () => void): Promise<void> => {
      if (nodes.length === 0) {
        return
      }
      if (nodes.length === 1) {
        return requestDelete(nodes[0], returnFocus)
      }
      const roots = selectDeletionRoots(nodes)
      // Mixed batches must distinguish permanent remote deletion from local Trash.
      const hasLocalDelete = roots.some(
        (node) => isLocalDeleteNode(node) && !isWslDeleteNode(node, isWindows)
      )
      const hasWslDelete = roots.some((node) => isWslDeleteNode(node, isWindows))
      const needsConfirmation = hasWslDelete || roots.some(needsRemoteDeleteConfirmation)
      const started = startFileExplorerOp()
      awaitUndoAfterFileOperation()
      // Clear selection after the whole batch so concurrent completions cannot restore stale partial sets.
      await (async () => {
        const deletedRoots = await runBatchDeletion({
          roots,
          // Local Trash remains prompt-free; only permanent deletes need confirmation.
          needsConfirmation,
          confirmBatch: () =>
            confirmOperation({
              title: translate('common.delete', 'Delete'),
              // Count selected children even when ancestor roots subsume their deletes.
              description: [
                hasLocalDelete
                  ? translate(
                      'auto.components.right.sidebar.useFileDeletion.deleteItems',
                      'Delete {{count}} items?',
                      { count: nodes.length, defaultValue_one: 'Delete {{count}} item?' }
                    )
                  : translate(
                      'auto.components.right.sidebar.useFileDeletion.permanentlyDeleteItems',
                      'Permanently delete {{count}} items?',
                      {
                        count: nodes.length,
                        defaultValue_one: 'Permanently delete {{count}} item?'
                      }
                    ),
                !hasLocalDelete
                  ? permanentBatchDeleteDescription(hasWslDelete)
                  : mixedBatchDeleteDescription(isWindows)
              ].join('\n'),
              confirmLabel: translate(
                'auto.components.right.sidebar.useFileDeletion.92276aceb7',
                'Delete'
              ),
              confirmVariant: 'destructive',
              returnFocus
            }),
          deleteNode: (node) =>
            runDelete(node, {
              started,
              onRecorded: node === roots.at(-1) ? started.end : undefined,
              skipConfirmation: needsConfirmation ? 'confirmed' : 'not-needed',
              returnFocus
            })
        })
        if (deletedRoots === null || deletedRoots.length === 0) {
          return
        }
        setSelectedPaths(remainingDeletionSelection(nodes, deletedRoots))
      })().finally(started.end)
    },
    [confirmOperation, isWindows, runDelete, requestDelete, setSelectedPaths]
  )

  return useMemo(
    () => ({
      deleteShortcutLabel,
      requestDelete,
      requestDeleteAll
    }),
    [deleteShortcutLabel, requestDelete, requestDeleteAll]
  )
}
