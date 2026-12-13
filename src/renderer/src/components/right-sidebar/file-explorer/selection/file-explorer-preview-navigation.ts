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
export function createFileExplorerPreviewScheduler(
  getPreview: () => ((node: TreeNode) => void) | undefined
): {
  schedule: (node: TreeNode, options: { repeat: boolean }) => void
  cancel: () => void
} {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const schedule = (node: TreeNode, { repeat }: { repeat: boolean }): void => {
    cancel()
    const preview = getPreview()
    if (!preview || node.isDirectory || node.isSymlink) {
      return
    }
    if (!repeat) {
      preview(node)
      return
    }
    timer = setTimeout(() => {
      timer = null
      getPreview()?.(node)
    }, HELD_ARROW_PREVIEW_DEBOUNCE_MS)
  }
  return { schedule, cancel }
}
