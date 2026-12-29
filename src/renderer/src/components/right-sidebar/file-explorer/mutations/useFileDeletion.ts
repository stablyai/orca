import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { dirname } from '@/lib/path'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import { runBatchDeletion, selectDeletionRoots } from './file-explorer-batch-deletion'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { captureFileExplorerOperationGuard } from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  getFileExplorerDeletionEditors,
  settleDeletionEditors
} from './file-explorer-deletion-editors'
import {
  confirmRemoteDelete,
  fileDeleteFailedMessage,
  getFileDeleteErrorMessage,
  isLocalDeleteNode,
  isWslDeleteNode,
  mixedBatchDeleteDescription,
  needsRemoteDeleteConfirmation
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
} from '../../../../../../shared/file-write/file-write-disk-precondition'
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
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

type UseFileDeletionParams = {
  activeWorktreeId: string | null
  closeFile: (fileId: string) => void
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
}

type UseFileDeletionResult = {
  deleteShortcutLabel: string
  requestDelete: (node: TreeNode) => void
  requestDeleteAll: (nodes: TreeNode[]) => void
}

export function useFileDeletion({
  activeWorktreeId,
  closeFile,
  refreshDir,
  setSelectedPaths,
  isWindows
}: UseFileDeletionParams): UseFileDeletionResult {
  const confirm = useFileOperationConfirmation()
  const deleteShortcutLabel = useShortcutLabel('fileExplorer.delete')
  // Deduplicate in-flight deletes per path without rerendering.
  const inFlightRef = useRef<Set<string>>(new Set())

  const runDelete = useCallback(
    async (node: TreeNode, options: RunDeleteOptions): Promise<boolean> => {
      if (inFlightRef.current.has(node.path)) {
        return false
      }
      inFlightRef.current.add(node.path)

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
              const confirmed = await confirmRemoteDelete(confirm, node)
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
            const state = useAppStore.getState()
            const worktree = activeWorktreeId ? state.getKnownWorktreeById(activeWorktreeId) : null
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
            // Snapshot before deletion, but record undo only after success to avoid poisoning the stack.
            // A link's read returns its target's text; writing that back would replace the link with a copy.
            const undoSnapshot =
              node.isDirectory || node.isSymlink
                ? null
                : await readDeleteUndoSnapshot(fileContext, node)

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
                  await assertRestoredFileUnchanged(currentContext(), node, undoSnapshot)
                  await deleteRuntimePath(currentContext(), node.path, node.isDirectory, {
                    permanent
                  })
                  for (const file of editors) {
                    closeFile(file.id)
                  }
                  await refreshDir(parentDir)
                }
              })
            } else {
              dropFileExplorerHistoryThrough(options.started.historyMark)
            }
            options.onRecorded?.()

            for (const file of filesToClose) {
              closeFile(file.id)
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
    [activeWorktreeId, closeFile, confirm, isWindows, refreshDir]
  )

  const requestDelete = useCallback(
    (node: TreeNode) => {
      const started = startFileExplorerOp()
      awaitUndoAfterFileOperation()
      setSelectedPaths(new Set([node.path]))
      void runDelete(node, { started, onRecorded: started.end })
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
    (nodes: TreeNode[]) => {
      if (nodes.length === 0) {
        return
      }
      if (nodes.length === 1) {
        requestDelete(nodes[0])
        return
      }
      const roots = selectDeletionRoots(nodes)
      // Mixed batches must distinguish permanent remote deletion from local Trash.
      const hasLocalDelete = roots.some(
        (node) => isLocalDeleteNode(node) && !isWslDeleteNode(node, isWindows)
      )
      const needsConfirmation = roots.some(
        (node) => needsRemoteDeleteConfirmation(node) || isWslDeleteNode(node, isWindows)
      )
      const started = startFileExplorerOp()
      awaitUndoAfterFileOperation()
      // Clear selection after the whole batch so concurrent completions cannot restore stale partial sets.
      void (async () => {
        const deletedRoots = await runBatchDeletion({
          roots,
          // Local Trash remains prompt-free; only permanent deletes need confirmation.
          needsConfirmation,
          confirmBatch: () =>
            confirm({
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
                  ? translate(
                      'auto.components.right.sidebar.useFileDeletion.dd029aa5cd',
                      'This permanently deletes the selected items and any directory contents on the remote host. This cannot be undone.'
                    )
                  : mixedBatchDeleteDescription(isWindows)
              ].join('\n'),
              confirmLabel: translate(
                'auto.components.right.sidebar.useFileDeletion.92276aceb7',
                'Delete'
              ),
              confirmVariant: 'destructive'
            }),
          deleteNode: (node) =>
            runDelete(node, {
              started,
              onRecorded: node === roots.at(-1) ? started.end : undefined,
              skipConfirmation: needsConfirmation ? 'confirmed' : 'not-needed'
            })
        })
        if (deletedRoots === null || deletedRoots.length === 0) {
          return
        }
        setSelectedPaths(
          new Set(
            nodes
              .filter(
                (node) =>
                  !deletedRoots.some((deleted) => isPathEqualOrDescendant(node.path, deleted.path))
              )
              .map((node) => node.path)
          )
        )
      })().finally(started.end)
    },
    [confirm, isWindows, runDelete, requestDelete, setSelectedPaths]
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
