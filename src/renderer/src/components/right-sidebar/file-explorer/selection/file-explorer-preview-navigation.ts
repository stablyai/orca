import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import type { AppState } from '@/store/types'
import { areEditorPreviewTabsEnabled } from '@/store/slices/editor/tabs/editor-preview-tab-setting'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getFileExplorerOwnerUnresolvedMessage,
  requireMatchingFileExplorerOperationRoute
} from '../navigation/file-explorer-operation-owner'
import { fileExplorerNodeTabRelativePath } from '../tree/file-explorer-directory-listing'
import { fileExplorerOwnerReadOnly, type TreeNode } from '../tree/file-explorer-types'

export type FileExplorerOpenFileFn = (
  params: {
    filePath: string
    relativePath: string
    worktreeId: string
    language: string
    mode: 'edit'
    runtimeEnvironmentId?: string | null
    readOnly?: boolean
  },
  options?: {
    preview?: boolean
    suppressActiveRuntimeFallback?: boolean
    focusEditor?: boolean
  }
) => string | Promise<string | undefined> | void

type FileExplorerPreviewNavigationState = Pick<
  AppState,
  | 'settings'
  | 'activeWorktreeId'
  | 'activeTabType'
  | 'activeTabTypeByWorktree'
  | 'activeFileId'
  | 'activeFileIdByWorktree'
  | 'openFiles'
>

/** Only auto-preview on arrow navigation when preview tabs are enabled and a file is already open in front. */
export function shouldPreviewFileExplorerNavigation(
  state: FileExplorerPreviewNavigationState,
  activeWorktreeId: string | null,
  targetPath: string
): boolean {
  if (!activeWorktreeId || !areEditorPreviewTabsEnabled(state)) {
    return false
  }
  const activeTabType =
    state.activeTabTypeByWorktree?.[activeWorktreeId] ??
    (state.activeWorktreeId === activeWorktreeId ? state.activeTabType : null)
  if (activeTabType !== 'editor') {
    return false
  }
  const activeFileId =
    state.activeFileIdByWorktree?.[activeWorktreeId] ??
    (state.activeWorktreeId === activeWorktreeId ? state.activeFileId : null)
  if (!activeFileId) {
    return false
  }
  const activeFile = state.openFiles.find((file) => file.id === activeFileId)
  if (
    !activeFile ||
    activeFile.worktreeId !== activeWorktreeId ||
    (activeFile.mode !== 'edit' && activeFile.mode !== 'markdown-preview')
  ) {
    return false
  }
  return activeFile.filePath !== targetPath
}

export function openFileExplorerFileNode(args: {
  node: TreeNode
  activeWorktreeId: string
  openFile: FileExplorerOpenFileFn
  escapesWorktree?: boolean
  preview: boolean
  focusEditor: boolean
}): void {
  const { node, activeWorktreeId, openFile, escapesWorktree = false, preview, focusEditor } = args
  let fileRuntimeEnvironmentId: string | null
  try {
    const route = requireMatchingFileExplorerOperationRoute(activeWorktreeId, node.operationOwner)
    fileRuntimeEnvironmentId = runtimeTargetEnvironmentId(route.target)
  } catch {
    toast.error(getFileExplorerOwnerUnresolvedMessage())
    return
  }
  openFile(
    {
      filePath: node.path,
      // Outside-project links use user-named absolute paths so reopening after restart preserves authorization.
      relativePath: escapesWorktree ? node.path : fileExplorerNodeTabRelativePath(node),
      worktreeId: activeWorktreeId,
      runtimeEnvironmentId: fileRuntimeEnvironmentId ?? undefined,
      ...(fileExplorerOwnerReadOnly(node.operationOwner) ? { readOnly: true } : {}),
      language: detectLanguage(node.name),
      mode: 'edit'
    },
    {
      preview,
      focusEditor,
      // Suppress runtime fallback for explicit local opens.
      suppressActiveRuntimeFallback: fileRuntimeEnvironmentId === null
    }
  )
}

const HELD_ARROW_PREVIEW_DEBOUNCE_MS = 80

/** Immediate preview on single arrow taps; coalesces held arrow repeats to avoid file-read storms. */
export function createFileExplorerPreviewScheduler(opts: {
  getPreview: () => ((node: TreeNode) => void) | undefined
  getActiveWorktreeId: () => string | null
  getSelectedPath: () => string | null
  isExplorerFocused?: () => boolean
}): {
  schedule: (node: TreeNode, options: { repeat: boolean }) => void
  cancel: () => void
  cancelIfNotPath: (selectedPath: string | null) => void
} {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingNodePath: string | null = null
  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    pendingNodePath = null
  }
  const cancelIfNotPath = (selectedPath: string | null): void => {
    if (pendingNodePath !== null && selectedPath !== pendingNodePath) {
      cancel()
    }
  }
  const schedule = (node: TreeNode, { repeat }: { repeat: boolean }): void => {
    cancel()
    const preview = opts.getPreview()
    if (!preview || node.isDirectory || node.isSymlink) {
      return
    }
    if (!repeat) {
      preview(node)
      return
    }
    const scheduledWorktreeId = opts.getActiveWorktreeId()
    const initialSelectedPath = opts.getSelectedPath()
    pendingNodePath = node.path
    timer = setTimeout(() => {
      timer = null
      const expectedPath = pendingNodePath
      pendingNodePath = null
      if (opts.getActiveWorktreeId() !== scheduledWorktreeId) {
        return
      }
      const currentSelectedPath = opts.getSelectedPath()
      // If selection moved elsewhere after scheduling (e.g. pointer click), discard the stale preview.
      if (
        currentSelectedPath !== null &&
        currentSelectedPath !== expectedPath &&
        currentSelectedPath !== initialSelectedPath
      ) {
        return
      }
      if (opts.isExplorerFocused && !opts.isExplorerFocused()) {
        return
      }
      opts.getPreview()?.(node)
    }, HELD_ARROW_PREVIEW_DEBOUNCE_MS)
  }
  return { schedule, cancel, cancelIfNotPath }
}

/** Manages debounced keyboard preview scheduling, cancelling on workspace switches, selection changes, or pointer clicks. */
export function useFileExplorerPreviewScheduler(
  opts: {
    containerRef: RefObject<HTMLDivElement | null>
    activeWorktreeId: string | null
    selectedNode: TreeNode | null
    previewNode?: (node: TreeNode) => void
  },
  active: boolean
): {
  schedule: (node: TreeNode, options: { repeat: boolean }) => void
  cancel: () => void
} {
  const { containerRef } = opts
  const selectedPath = opts.selectedNode?.path ?? null
  const previewNodeRef = useRef(opts.previewNode)
  const activeWorktreeIdRef = useRef(opts.activeWorktreeId)
  const selectedPathRef = useRef(selectedPath)
  const schedulerRef = useRef<ReturnType<typeof createFileExplorerPreviewScheduler> | null>(null)
  const schedule = useCallback(
    (node: TreeNode, options: { repeat: boolean }) => {
      if (schedulerRef.current === null) {
        schedulerRef.current = createFileExplorerPreviewScheduler({
          getPreview: () => previewNodeRef.current,
          getActiveWorktreeId: () => activeWorktreeIdRef.current,
          getSelectedPath: () => selectedPathRef.current,
          isExplorerFocused: () => {
            const container = containerRef.current
            return (
              container !== null &&
              typeof document !== 'undefined' &&
              container.contains(document.activeElement)
            )
          }
        })
      }
      schedulerRef.current.schedule(node, options)
    },
    [containerRef]
  )
  const cancel = useCallback(() => {
    schedulerRef.current?.cancel()
  }, [])

  useLayoutEffect(() => {
    if (activeWorktreeIdRef.current !== opts.activeWorktreeId) {
      activeWorktreeIdRef.current = opts.activeWorktreeId
      schedulerRef.current?.cancel()
    }
    previewNodeRef.current = opts.previewNode
  }, [opts.activeWorktreeId, opts.previewNode])

  useLayoutEffect(() => {
    selectedPathRef.current = selectedPath
    schedulerRef.current?.cancelIfNotPath(selectedPath)
  }, [selectedPath])

  useEffect(() => {
    if (!active) {
      schedulerRef.current?.cancel()
    }
  }, [active])

  useEffect(() => {
    const container = opts.containerRef.current
    const onPointerDown = (): void => schedulerRef.current?.cancel()
    const onFocusOut = (event: FocusEvent): void => {
      if (!container) {
        return
      }
      const nextTarget = event.relatedTarget instanceof Node ? event.relatedTarget : null
      if (!nextTarget || !container.contains(nextTarget)) {
        schedulerRef.current?.cancel()
      }
    }
    container?.addEventListener('pointerdown', onPointerDown, true)
    container?.addEventListener('focusout', onFocusOut)
    return () => {
      schedulerRef.current?.cancel()
      container?.removeEventListener('pointerdown', onPointerDown, true)
      container?.removeEventListener('focusout', onFocusOut)
    }
  }, [opts.containerRef])

  return useMemo(() => ({ schedule, cancel }), [schedule, cancel])
}
