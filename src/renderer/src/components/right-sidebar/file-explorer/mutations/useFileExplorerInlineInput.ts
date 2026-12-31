import { useCallback, useEffect, useRef, useState } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { initialContentForNewFile } from '#shared/editor/notebooks/new-ipynb-content'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { getUtf8ByteLength } from '#shared/text/utf8-byte-limits'
import { renamedFileName } from '#shared/file-names/renamed-file-name'
import { basename, dirname, getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { renameFileOnDisk } from '@/lib/editor/file-operations/rename-file'
import type { InlineInput } from './file-explorer-inline-input-row'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { awaitUndoAfterFileOperation } from './undo-after-file-operation'
import {
  commitFileExplorerOp,
  startFileExplorerOp
} from '@/lib/files/explorer/fileExplorerUndoRedo'
import {
  createRuntimePath,
  discardRuntimePath
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { getFileExplorerDeletionEditors } from './file-explorer-deletion-editors'
import {
  isMissingRuntimePathError,
  statRuntimePath
} from '@/runtime/files/metadata/runtime-file-metadata-client'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { translate } from '@/i18n/i18n'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'
import { stripIpcInvokeWrapper } from '@/runtime/errors/ipc-invoke-wrapper'
import {
  resolveExplorerPlacementWorkspaceId,
  useFileExplorerWorkspaceScope
} from '../panel/file-explorer-workspace-context'

type UseFileExplorerInlineInputParams = {
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  expanded: Set<string>
  scrollRef: React.RefObject<HTMLDivElement | null>
  refreshDir: (dirPath: string) => Promise<void>
}

type UseFileExplorerInlineInputResult = {
  inlineInput: InlineInput | null
  startNew: (type: 'file' | 'folder', parentPath: string, depth: number) => void
  startRename: (node: TreeNode) => void
  dismissInlineInput: () => void
  /** Closes the input without moving focus to the tree, for when the user went elsewhere. */
  clearInlineInput: () => void
  handleInlineSubmit: (value: string) => void
}

// Why: a new notebook holds a template, so a non-empty file may still be only what the create wrote.
async function holdsOnlyCreatedContent(
  context: RuntimeFileOperationArgs,
  path: string,
  size: number
): Promise<boolean> {
  if (size === 0) {
    return true
  }
  const initial = initialContentForNewFile(basename(path))
  if (size !== getUtf8ByteLength(initial)) {
    return false
  }
  const read = await readWorktreeFileContent(context, path)
  return !read.isBinary && read.content === initial
}

/** Undo of a create may remove only what the create made, never content added since. */
async function assertCreatedPathUnchanged(
  context: RuntimeFileOperationArgs,
  path: string,
  kind: 'file' | 'directory'
): Promise<void> {
  let unchanged: boolean
  try {
    unchanged =
      kind === 'directory'
        ? (await readRuntimeDirectory(context, path)).length === 0
        : await holdsOnlyCreatedContent(context, path, (await statRuntimePath(context, path)).size)
  } catch (error) {
    if (isMissingRuntimePathError(error)) {
      return
    }
    throw error
  }
  const state = useAppStore.getState()
  if (
    !unchanged ||
    (kind === 'file' &&
      getFileExplorerDeletionEditors(state, path, context).some((file) => file.isDirty))
  ) {
    throw new Error(
      translate(
        'components.toastFallbacks.undoCreateKeptContent',
        "'{{name}}' has content added after it was created, so Undo kept it.",
        { name: basename(path) }
      )
    )
  }
}

/** Positions creation input under the displayed root while retaining true workspace paths for edits and undo. */
export function useFileExplorerInlineInput({
  activeWorktreeId,
  worktreePath,
  displayRootPath = worktreePath,
  expanded,
  scrollRef,
  refreshDir
}: UseFileExplorerInlineInputParams): UseFileExplorerInlineInputResult {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
  const scopedPlacementId = explorerScope?.placementWorkspaceId
  const toggleDir = appStoreActions.toggleDir
  const openFile = appStoreActions.openFile
  const [inlineInput, setInlineInput] = useState<InlineInput | null>(null)
  const scrollFocusFrameRef = useRef<number | null>(null)

  const cancelScrollFocusFrame = useCallback((): void => {
    if (scrollFocusFrameRef.current === null) {
      return
    }
    cancelAnimationFrame(scrollFocusFrameRef.current)
    scrollFocusFrameRef.current = null
  }, [])

  useEffect(() => cancelScrollFocusFrame, [cancelScrollFocusFrame])

  // A hidden tree keeps its watch; an open input would defer every event until the tree returns.
  useEffect(() => {
    if (!worktreePath) {
      setInlineInput(null)
    }
  }, [worktreePath])

  const scheduleScrollFocus = useCallback((): void => {
    cancelScrollFocusFrame()
    scrollFocusFrameRef.current = requestAnimationFrame(() => {
      scrollFocusFrameRef.current = null
      scrollRef.current?.focus()
    })
  }, [cancelScrollFocusFrame, scrollRef])

  const startNew = useCallback(
    (type: 'file' | 'folder', parentPath: string, depth: number) => {
      if (activeWorktreeId && parentPath !== displayRootPath && !expanded.has(parentPath)) {
        toggleDir(activeWorktreeId, parentPath)
      }
      setInlineInput({
        parentPath,
        type,
        depth,
        operationOwner: getFileExplorerOperationOwner(activeWorktreeId, scopedHostId)
      })
    },
    [activeWorktreeId, displayRootPath, expanded, scopedHostId, toggleDir]
  )

  const startRename = useCallback(
    (node: TreeNode) =>
      setInlineInput({
        parentPath: dirname(node.path),
        type: 'rename',
        depth: node.depth,
        existingName: node.name,
        existingPath: node.path,
        existingIsDirectory: node.isDirectory,
        operationOwner: node.operationOwner
      }),
    []
  )

  const clearInlineInput = useCallback(() => setInlineInput(null), [])

  const dismissInlineInput = useCallback(() => {
    setInlineInput(null)
    scheduleScrollFocus()
  }, [scheduleScrollFocus])

  const handleInlineSubmit = useCallback(
    (value: string) => {
      const name =
        inlineInput?.type === 'rename'
          ? renamedFileName(value, inlineInput.existingName ?? '')
          : value.trim()
      if (!inlineInput || !name || !activeWorktreeId || !worktreePath) {
        // Enter closes the field from inside it; after a click elsewhere the focus belongs there.
        const field = document.activeElement
        if (field instanceof HTMLInputElement && scrollRef.current?.contains(field)) {
          scheduleScrollFocus()
        }
        setInlineInput(null)
        return
      }
      const run = async (): Promise<void> => {
        if (inlineInput.type === 'rename' && inlineInput.existingPath) {
          const renamed = renameFileOnDisk({
            oldPath: inlineInput.existingPath,
            newName: name,
            worktreeId: activeWorktreeId,
            worktreePath,
            operationOwner: inlineInput.operationOwner,
            ...(scopedHostId ? { hostId: scopedHostId } : {}),
            refreshDir
          })
          // A click elsewhere also submits, and Undo then belongs there.
          if (scrollRef.current?.contains(document.activeElement)) {
            awaitUndoAfterFileOperation()
          }
          await renamed
        } else {
          const fullPath = joinPath(inlineInput.parentPath, name)
          const started = startFileExplorerOp()
          try {
            const operationGuard = captureFileExplorerOperationGuard(
              activeWorktreeId,
              inlineInput.operationOwner,
              scopedHostId
            )
            const operationRoute = operationGuard.route
            const fileContext = {
              target: operationRoute.target,
              worktreeId: activeWorktreeId,
              worktreePath,
              connectionId: operationRoute.connectionId,
              expectedExecutionHostId: operationRoute.expectedExecutionHostId,
              expectedSshTargetId: operationRoute.expectedSshTargetId,
              expectedSshConnectionGeneration: operationRoute.expectedSshConnectionGeneration
            }
            const kind = inlineInput.type === 'folder' ? 'directory' : 'file'
            const currentContext = (): RuntimeFileOperationArgs => {
              const currentRoute = operationGuard.assertCurrent()
              return {
                ...fileContext,
                target: currentRoute.target,
                connectionId: currentRoute.connectionId
              }
            }
            operationGuard.assertCurrent()
            await createRuntimePath(fileContext, fullPath, kind)
            const parentForRefresh = inlineInput.parentPath
            commitFileExplorerOp(started, {
              undo: async () => {
                const context = currentContext()
                await assertCreatedPathUnchanged(context, fullPath, kind)
                await discardRuntimePath(context, fullPath, kind === 'directory')
                await refreshDir(parentForRefresh)
              },
              redo: async () => {
                await createRuntimePath(currentContext(), fullPath, kind)
                await refreshDir(parentForRefresh)
              }
            })
            await refreshDir(inlineInput.parentPath)
            if (inlineInput.type === 'file') {
              const runtimeEnvironmentId = runtimeTargetEnvironmentId(fileContext.target)
              // The open notes who holds focus, so the tree must have it before then.
              if (scrollFocusFrameRef.current !== null) {
                cancelScrollFocusFrame()
                scrollRef.current?.focus()
              }
              const placementId = resolveExplorerPlacementWorkspaceId(
                activeWorktreeId,
                scopedPlacementId
              )
              await openFile(
                {
                  filePath: fullPath,
                  relativePath: getRelativePathInsideRoot(fullPath, worktreePath) ?? name,
                  worktreeId: activeWorktreeId,
                  runtimeEnvironmentId: runtimeEnvironmentId ?? undefined,
                  language: detectLanguage(name),
                  mode: 'edit'
                },
                {
                  suppressActiveRuntimeFallback: runtimeEnvironmentId === null,
                  newlyCreated: true,
                  // A slow host can answer after the user has moved on to another field.
                  focusEditor: typingFocusTarget() === null,
                  ...(placementId ? { placementWorkspaceId: placementId } : {}),
                  ...(scopedHostId ? { executionHostId: scopedHostId } : {})
                }
              )
            }
            started.end()
          } catch (err) {
            // Why: ended in both branches, not in finally, which the React Compiler can't lower.
            started.end()
            await refreshDir(inlineInput.parentPath)
            toast.error(
              stripIpcInvokeWrapper(
                err,
                translate(
                  'components.toastFallbacks.fileCreateFailed',
                  "Failed to create '{{name}}'.",
                  { name }
                )
              )
            )
          }
        }
      }
      void run()
      setInlineInput(null)
      scheduleScrollFocus()
    },
    [
      inlineInput,
      activeWorktreeId,
      worktreePath,
      refreshDir,
      openFile,
      scopedHostId,
      scopedPlacementId,
      cancelScrollFocusFrame,
      scheduleScrollFocus,
      scrollRef
    ]
  )

  return {
    inlineInput,
    startNew,
    startRename,
    dismissInlineInput,
    clearInlineInput,
    handleInlineSubmit
  }
}
