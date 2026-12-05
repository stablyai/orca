import { useCallback, useEffect, useMemo, useRef } from 'react'
import type React from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { basename, dirname, joinPath } from '@/lib/path'
import { extractIpcErrorMessage, renameFileOnDisk } from '@/lib/editor/file-operations/rename-file'
import type { InlineInput } from './file-explorer-inline-input-row'
import type { TreeNode } from '../tree/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { commitFileExplorerOp } from './fileExplorerUndoRedo'
import {
  createRuntimePath,
  deleteRuntimePath
} from '@/runtime/files/mutations/runtime-file-mutation-client'
import {
  captureFileExplorerOperationGuard,
  getFileExplorerOperationOwner
} from '../navigation/file-explorer-operation-owner'
import {
  isMissingRuntimePathError,
  statRuntimePath
} from '@/runtime/files/metadata/runtime-file-metadata-client'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { translate } from '@/i18n/i18n'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'

export type InlineInputControl = {
  /** Owned by the caller because the row projection reads the create input's parent folder. */
  inlineInput: InlineInput | null
  setInlineInput: React.Dispatch<React.SetStateAction<InlineInput | null>>
}

type UseFileExplorerInlineInputParams = InlineInputControl & {
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath?: string | null
  expanded: Set<string>
  rowProjection: FileExplorerRowProjection
  scrollRef: React.RefObject<HTMLDivElement | null>
  refreshDir: (dirPath: string) => Promise<void>
}

type UseFileExplorerInlineInputResult = {
  inlineInput: InlineInput | null
  inlineInputIndex: number
  startNew: (type: 'file' | 'folder', parentPath: string, depth: number) => void
  startRename: (node: TreeNode) => void
  dismissInlineInput: () => void
  handleInlineSubmit: (value: string) => void
}

/** Undo of a create may remove only what the create made, never content added since. */
async function assertCreatedPathStillEmpty(
  context: RuntimeFileOperationArgs,
  path: string,
  kind: 'file' | 'directory'
): Promise<void> {
  let empty: boolean
  try {
    // Why: byte size, not decoded content.
    empty =
      kind === 'directory'
        ? (await readRuntimeDirectory(context, path)).length === 0
        : (await statRuntimePath(context, path)).size === 0
  } catch (error) {
    if (isMissingRuntimePathError(error)) {
      return
    }
    throw error
  }
  if (!empty) {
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
  rowProjection,
  scrollRef,
  refreshDir,
  inlineInput,
  setInlineInput
}: UseFileExplorerInlineInputParams): UseFileExplorerInlineInputResult {
  const toggleDir = useAppStore((s) => s.toggleDir)
  const openFile = useAppStore((s) => s.openFile)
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
  }, [setInlineInput, worktreePath])

  const scheduleScrollFocus = useCallback((): void => {
    cancelScrollFocusFrame()
    scrollFocusFrameRef.current = requestAnimationFrame(() => {
      scrollFocusFrameRef.current = null
      scrollRef.current?.focus()
    })
  }, [cancelScrollFocusFrame, scrollRef])

  const inlineInputIndex = useMemo(() => {
    if (!inlineInput || inlineInput.type === 'rename') {
      return -1
    }
    return rowProjection.getInsertIndexAfterSubtree(inlineInput.parentPath, displayRootPath)
  }, [inlineInput, rowProjection, displayRootPath])

  const startNew = useCallback(
    (type: 'file' | 'folder', parentPath: string, depth: number) => {
      if (activeWorktreeId && parentPath !== displayRootPath && !expanded.has(parentPath)) {
        toggleDir(activeWorktreeId, parentPath)
      }
      setInlineInput({
        parentPath,
        type,
        depth,
        operationOwner: getFileExplorerOperationOwner(activeWorktreeId)
      })
    },
    [activeWorktreeId, displayRootPath, expanded, setInlineInput, toggleDir]
  )

  const startRename = useCallback(
    (node: TreeNode) =>
      setInlineInput({
        parentPath: dirname(node.path),
        type: 'rename',
        depth: node.depth,
        existingName: node.name,
        existingPath: node.path,
        operationOwner: node.operationOwner
      }),
    [setInlineInput]
  )

  const dismissInlineInput = useCallback(() => {
    setInlineInput(null)
    scheduleScrollFocus()
  }, [scheduleScrollFocus, setInlineInput])

  const handleInlineSubmit = useCallback(
    (value: string) => {
      if (!inlineInput || !value.trim() || !activeWorktreeId || !worktreePath) {
        setInlineInput(null)
        return
      }
      const name = value.trim()
      if (inlineInput.type === 'rename' && name === inlineInput.existingName) {
        setInlineInput(null)
        return
      }
      const run = async (): Promise<void> => {
        if (inlineInput.type === 'rename' && inlineInput.existingPath) {
          await renameFileOnDisk({
            oldPath: inlineInput.existingPath,
            newName: name,
            worktreeId: activeWorktreeId,
            worktreePath,
            operationOwner: inlineInput.operationOwner,
            refreshDir
          })
        } else {
          const fullPath = joinPath(inlineInput.parentPath, name)
          try {
            const operationGuard = captureFileExplorerOperationGuard(
              activeWorktreeId,
              inlineInput.operationOwner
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
            commitFileExplorerOp({
              undo: async () => {
                const context = currentContext()
                await assertCreatedPathStillEmpty(context, fullPath, kind)
                await deleteRuntimePath(context, fullPath, kind === 'directory')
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
              openFile(
                {
                  filePath: fullPath,
                  relativePath: worktreePath ? fullPath.slice(worktreePath.length + 1) : name,
                  worktreeId: activeWorktreeId,
                  runtimeEnvironmentId: runtimeEnvironmentId ?? undefined,
                  language: detectLanguage(name),
                  mode: 'edit'
                },
                { suppressActiveRuntimeFallback: runtimeEnvironmentId === null }
              )
            }
          } catch (err) {
            await refreshDir(inlineInput.parentPath)
            toast.error(
              extractIpcErrorMessage(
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
      scheduleScrollFocus,
      setInlineInput
    ]
  )

  return {
    inlineInput,
    inlineInputIndex,
    startNew,
    startRename,
    dismissInlineInput,
    handleInlineSubmit
  }
}
