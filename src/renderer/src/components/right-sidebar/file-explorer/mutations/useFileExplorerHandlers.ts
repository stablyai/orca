import { useCallback, useRef } from 'react'
import type React from 'react'
import type { RefObject } from 'react'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { toast } from 'sonner'
import type { TreeNode } from '../tree/file-explorer-types'
import { FILE_EXPLORER_DRAGGABLE_SELECTOR } from './file-explorer-drag-scroll-marker'
import { translate } from '@/i18n/i18n'
import {
  getFileExplorerOwnerUnresolvedMessage,
  requireMatchingFileExplorerOperationRoute
} from '../navigation/file-explorer-operation-owner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { fileExplorerNodeTabRelativePath } from '../tree/file-explorer-directory-listing'
import { useAppStore } from '@/store'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { captureDeferredEditorOpen } from '@/lib/editor/file-operations/deferred-file-open'
import type { OpenFileOptions } from '@/store/slices/editor/types/editor-files-slice'
import { NON_ASCII } from '../../../../../../shared/quick-open/quick-open-path-search'
import {
  isLocalWorktreeEdit,
  matchesListedFilePath
} from '../../source-control/listing/listed-git-file-path'

type UseFileExplorerHandlersParams = {
  activeWorktreeId: string | null
  runtimeEnvironmentId?: string | null
  openFile: (
    params: {
      filePath: string
      relativePath: string
      worktreeId: string
      language: string
      mode: 'edit'
      runtimeEnvironmentId?: string | null
    },
    options?: OpenFileOptions
  ) => string | void
  makePreviewFilePermanent: (filePath: string) => void
  toggleDir: (worktreeId: string, dirPath: string) => void
  canToggleDirectories?: boolean
  loadDir: (
    dirPath: string,
    depth: number,
    options?: { force?: boolean; failOnError?: boolean; wakeWslDistro?: boolean }
  ) => Promise<boolean>
  statPath: (path: string) => Promise<{ isDirectory: boolean; escapesWorktree?: boolean }>
  markPathAsDirectory: (path: string) => void
  setSelectedPath: (path: string) => void
  scrollRef: RefObject<HTMLDivElement | null>
}

type UseFileExplorerHandlersReturn = {
  handleClick: (node: TreeNode) => void
  handleDoubleClick: (node: TreeNode) => void
  handleWheelCapture: (e: React.WheelEvent<HTMLDivElement>) => void
}

type OpenFileParams = Parameters<UseFileExplorerHandlersParams['openFile']>[0]

export async function activateFileExplorerNode(args: {
  node: TreeNode
  activeWorktreeId: string | null
  runtimeEnvironmentId?: string | null
  openFile: UseFileExplorerHandlersParams['openFile']
  shouldKeepOpen?: () => boolean
  toggleDir: (worktreeId: string, dirPath: string) => void
  canToggleDirectories?: boolean
  loadDir: UseFileExplorerHandlersParams['loadDir']
  statPath: UseFileExplorerHandlersParams['statPath']
  markPathAsDirectory: (path: string) => void
  setSelectedPath: (path: string) => void
}): Promise<void> {
  const {
    node,
    activeWorktreeId,
    openFile,
    toggleDir,
    canToggleDirectories = true,
    loadDir,
    statPath,
    markPathAsDirectory,
    setSelectedPath
  } = args
  if (!activeWorktreeId) {
    return
  }
  setSelectedPath(node.path)
  if (node.isDirectory) {
    if (!canToggleDirectories) {
      return
    }
    toggleDir(activeWorktreeId, node.path)
    return
  }
  let escapesWorktree = false
  if (node.isSymlink) {
    // Resolve symlinks only on explicit activation because targets may be protected by macOS TCC.
    let target: { isDirectory: boolean; escapesWorktree?: boolean } | null = null
    try {
      target = await statPath(node.path)
    } catch {
      // Let the editor report unresolved target errors instead of dead-ending the click.
    }
    escapesWorktree = target?.escapesWorktree === true
    if (target?.isDirectory) {
      // A user's expand may start a stopped WSL distro.
      const loadedAsDirectory = await loadDir(node.path, node.depth, {
        force: true,
        failOnError: true,
        wakeWslDistro: true
      })
      if (loadedAsDirectory) {
        markPathAsDirectory(node.path)
        if (canToggleDirectories) {
          toggleDir(activeWorktreeId, node.path)
        }
      } else {
        toast.error(
          translate(
            'auto.components.right.sidebar.useFileExplorerHandlers.32cd9fd991',
            'Cannot open symlink target'
          )
        )
      }
      return
    }
  }
  let fileRuntimeEnvironmentId: string | null
  try {
    const route = requireMatchingFileExplorerOperationRoute(activeWorktreeId, node.operationOwner)
    fileRuntimeEnvironmentId = runtimeTargetEnvironmentId(route.target)
  } catch {
    toast.error(getFileExplorerOwnerUnresolvedMessage())
    return
  }
  const file: OpenFileParams = {
    filePath: node.path,
    // Outside-project links use user-named absolute paths so reopening after restart preserves authorization.
    relativePath: escapesWorktree ? node.path : fileExplorerNodeTabRelativePath(node),
    worktreeId: activeWorktreeId,
    runtimeEnvironmentId: fileRuntimeEnvironmentId ?? undefined,
    language: detectLanguage(node.name),
    mode: 'edit'
  }
  let options: OpenFileOptions = {
    preview: true,
    focusEditor: true,
    suppressActiveRuntimeFallback: fileRuntimeEnvironmentId === null
  }
  if (
    node.operationOwner?.kind === 'local' &&
    !escapesWorktree &&
    NON_ASCII.test(node.path) &&
    typeof navigator !== 'undefined' &&
    navigator.userAgent.includes('Mac') &&
    !isPairedWebClientWindow()
  ) {
    const state = useAppStore.getState()
    const localTabs = state.openFiles.filter((tab) => isLocalWorktreeEdit(tab, activeWorktreeId))
    const composedPath = node.path.normalize('NFC')
    const alias = localTabs.some((tab) => tab.filePath === node.path)
      ? undefined
      : localTabs.find((tab) => tab.filePath.normalize('NFC') === composedPath)
    if (alias) {
      const resolvePlacement = captureDeferredEditorOpen(state, activeWorktreeId, options)
      const matches = await matchesListedFilePath(window.api.fs, node.path, alias.filePath)
      const latest = useAppStore.getState()
      const placement = resolvePlacement(latest, !args.shouldKeepOpen?.())
      if (!placement) {
        return
      }
      try {
        requireMatchingFileExplorerOperationRoute(activeWorktreeId, node.operationOwner)
      } catch {
        return
      }
      options = placement
      if (
        matches &&
        !latest.openFiles.some(
          (tab) => tab.filePath === node.path && isLocalWorktreeEdit(tab, activeWorktreeId)
        ) &&
        latest.openFiles.some(
          (tab) =>
            tab.id === alias.id &&
            tab.filePath === alias.filePath &&
            isLocalWorktreeEdit(tab, activeWorktreeId)
        )
      ) {
        file.filePath = alias.filePath
        file.relativePath = alias.relativePath
      }
    }
  }
  openFile(file, options)
}

export function useFileExplorerHandlers({
  activeWorktreeId,
  runtimeEnvironmentId,
  openFile,
  makePreviewFilePermanent,
  toggleDir,
  canToggleDirectories = true,
  loadDir,
  statPath,
  markPathAsDirectory,
  setSelectedPath,
  scrollRef
}: UseFileExplorerHandlersParams): UseFileExplorerHandlersReturn {
  type RowOpen = { path: string; fileId?: string; keep: boolean }
  const currentOpen = useRef<RowOpen | null>(null)
  const handleClick = useCallback(
    (node: TreeNode) => {
      const request: RowOpen = { path: node.path, keep: false }
      currentOpen.current = request
      void activateFileExplorerNode({
        node,
        activeWorktreeId,
        runtimeEnvironmentId,
        openFile: (file, options) => {
          const isCurrent = currentOpen.current === request
          if (isCurrent || request.keep) {
            const selection = isCurrent ? options?.selection : 'none'
            request.fileId =
              openFile(file, {
                ...options,
                preview: !request.keep,
                selection,
                focusEditor: isCurrent ? options?.focusEditor : false
              }) ?? file.filePath
            // Reusing an existing tab without selecting it skips promotion on activation.
            if (request.keep && selection === 'none') {
              makePreviewFilePermanent(request.fileId)
            }
          }
        },
        shouldKeepOpen: () => request.keep,
        toggleDir,
        canToggleDirectories,
        loadDir,
        statPath,
        markPathAsDirectory,
        setSelectedPath
      })
    },
    [
      activeWorktreeId,
      runtimeEnvironmentId,
      canToggleDirectories,
      loadDir,
      makePreviewFilePermanent,
      markPathAsDirectory,
      openFile,
      statPath,
      toggleDir,
      setSelectedPath
    ]
  )

  const handleDoubleClick = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || node.isDirectory) {
        return
      }
      const request = currentOpen.current
      if (request?.path === node.path) {
        request.keep = true
      }
      makePreviewFilePermanent(
        request?.path === node.path ? (request.fileId ?? node.path) : node.path
      )
    },
    [activeWorktreeId, makePreviewFilePermanent]
  )

  const handleWheelCapture = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const container = scrollRef.current
      if (!container || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) {
        return
      }
      const target = e.target
      if (!(target instanceof Element) || !target.closest(FILE_EXPLORER_DRAGGABLE_SELECTOR)) {
        return
      }
      if (container.scrollHeight <= container.clientHeight) {
        return
      }
      e.preventDefault()
      container.scrollTop += e.deltaY
    },
    [scrollRef]
  )

  return { handleClick, handleDoubleClick, handleWheelCapture }
}
