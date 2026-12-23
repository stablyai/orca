import { useCallback, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { dirname } from '@/lib/path'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import { runBatchDeletion, selectDeletionRoots } from './file-explorer-batch-deletion'
import type { TreeNode } from '../tree/file-explorer-types'
import { captureFileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import {
  closeDeletedEditors,
  getFileExplorerDeletionEditors,
  settleDeletionEditors,
  type FileExplorerDeletionEditor
} from './file-explorer-deletion-editors'
import {
  confirmRemoteDelete,
  fileDeleteFailedMessage,
  getFileDeleteErrorMessage,
  isLocalDeleteNode,
  mixedBatchDeleteDescription,
  needsRemoteDeleteConfirmation
} from './file-explorer-delete-classification'
import {
  commitFileExplorerOp,
  dropFileExplorerHistoryThrough,
  getFileExplorerHistoryMark
} from './fileExplorerUndoRedo'
import {
  deleteRuntimePath,
  writeRuntimeFile
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  assertFileWriteApplied,
  missingOrIdenticalPrecondition
} from '../../../../../../shared/file-write/file-write-disk-precondition'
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
  openFiles?: FileExplorerDeletionEditor[]
  refreshDir: (dirPath: string) => Promise<void>
  setSelectedPaths: (paths: Set<string>) => void
  isWindows: boolean
}

type RunDeleteOptions = {
  historyMark: number
  skipConfirmation?: boolean
  editors: FileExplorerDeletionEditor[]
}

type UseFileDeletionResult = {
  deleteShortcutLabel: string
  requestDelete: (node: TreeNode) => void
  requestDeleteAll: (nodes: TreeNode[]) => void
}

export function useFileDeletion({
  activeWorktreeId,
  openFiles,
  refreshDir,
  setSelectedPaths,
  isWindows
}: UseFileDeletionParams): UseFileDeletionResult {
  const confirm = useConfirmationDialog()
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
            if (isRemote && !options.skipConfirmation) {
              const confirmed = await confirmRemoteDelete(confirm, node)
              if (!confirmed) {
                return false
              }
            }

            const operationRoute = operationGuard.assertCurrent()
            const filesToClose = getFileExplorerDeletionEditors(
              useAppStore.getState(),
              options.editors,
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
              confirm,
              deletePath: (deleteOptions) =>
                deleteRuntimePath(fileContext, node.path, node.isDirectory, deleteOptions),
              beforePermanentDelete: () => operationGuard.assertCurrent()
            })
            if (!deletion) {
              return false
            }
            const { permanent } = deletion
            let restoreTabs = closeDeletedEditors(
              node.path,
              fileContext,
              filesToClose,
              undoSnapshot !== null
            )

            if (undoSnapshot) {
              const currentContext = (): RuntimeFileOperationArgs => {
                const currentRoute = operationGuard.assertCurrent()
                return {
                  ...fileContext,
                  target: currentRoute.target,
                  connectionId: currentRoute.connectionId
                }
              }
              commitFileExplorerOp(options.historyMark, {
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
                  restoreTabs()
                  await refreshDir(parentDir)
                },
                redo: async () => {
                  const storeAtRedo = useAppStore.getState()
                  const editors = getFileExplorerDeletionEditors(
                    storeAtRedo,
                    storeAtRedo.openFiles,
                    node.path,
                    operationGuard.assertCurrent()
                  )
                  await settleDeletionEditors(editors)
                  await assertRestoredFileUnchanged(currentContext(), node, undoSnapshot)
                  const context = currentContext()
                  await deleteRuntimePath(context, node.path, node.isDirectory, { permanent })
                  restoreTabs = closeDeletedEditors(node.path, context, editors, true)
                  await refreshDir(parentDir)
                }
              })
            } else {
              dropFileExplorerHistoryThrough(options.historyMark)
            }

            if (activeWorktreeId) {
              useAppStore.setState((state) => {
                const currentExpanded = state.expandedDirs[activeWorktreeId] ?? new Set<string>()
                const nextExpanded = new Set(
                  Array.from(currentExpanded).filter(
                    (dirPath) => !isPathEqualOrDescendant(dirPath, node.path)
                  )
                )

                if (nextExpanded.size === currentExpanded.size) {
                  return state
                }

                const expandedDirs = { ...state.expandedDirs, [activeWorktreeId]: nextExpanded }
                return { expandedDirs }
              })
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
    [activeWorktreeId, confirm, isWindows, refreshDir]
  )

  const requestDelete = useCallback(
    (node: TreeNode) => {
      const historyMark = getFileExplorerHistoryMark()
      const editors = openFiles ?? useAppStore.getState().openFiles
      setSelectedPaths(new Set([node.path]))
      void runDelete(node, { historyMark, editors }).then((deleted) => {
        if (deleted) {
          setSelectedPaths(new Set())
        }
      })
    },
    [openFiles, runDelete, setSelectedPaths]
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
      const editors = openFiles ?? useAppStore.getState().openFiles
      const roots = selectDeletionRoots(nodes)
      // Mixed batches must distinguish permanent remote deletion from local Trash.
      const hasLocalDelete = roots.some(isLocalDeleteNode)
      const historyMark = getFileExplorerHistoryMark()
      // Clear selection after the whole batch so concurrent completions cannot restore stale partial sets.
      void (async () => {
        const deletedRoots = await runBatchDeletion({
          roots,
          // Local Trash remains prompt-free; only remote roots need confirmation.
          needsConfirmation: roots.some(needsRemoteDeleteConfirmation),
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
          deleteNode: (node) => runDelete(node, { historyMark, editors, skipConfirmation: true })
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
      })()
    },
    [confirm, isWindows, openFiles, runDelete, requestDelete, setSelectedPaths]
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
