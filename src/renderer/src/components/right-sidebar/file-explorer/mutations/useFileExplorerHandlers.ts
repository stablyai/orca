import { useCallback, useRef } from 'react'
import type React from 'react'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import type { TreeNode } from '../tree/file-explorer-types'
import { FILE_EXPLORER_DRAGGABLE_SELECTOR } from './file-explorer-drag-scroll-marker'
import { translate } from '@/i18n/i18n'
import {
  openFileExplorerFileNode,
  shouldPreviewFileExplorerNavigation,
  type FileExplorerOpenFileFn
} from '../selection/file-explorer-preview-navigation'

type UseFileExplorerHandlersParams = {
  activeWorktreeId: string | null
  runtimeEnvironmentId?: string | null
  openFile: FileExplorerOpenFileFn
  makePreviewFilePermanent: (fileId: string) => void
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
  handleKeyboardActivate: (node: TreeNode) => void
  handleDoubleClick: (node: TreeNode) => void
  handlePreviewNavigate: (node: TreeNode) => void
  handleWheelCapture: (e: React.WheelEvent<HTMLDivElement>) => void
}

export async function activateFileExplorerNode(args: {
  node: TreeNode
  activeWorktreeId: string | null
  runtimeEnvironmentId?: string | null
  openFile: FileExplorerOpenFileFn
  toggleDir: (worktreeId: string, dirPath: string) => void
  canToggleDirectories?: boolean
  loadDir: UseFileExplorerHandlersParams['loadDir']
  statPath: UseFileExplorerHandlersParams['statPath']
  markPathAsDirectory: (path: string) => void
  setSelectedPath: (path: string) => void
  preview?: boolean
  focusEditor?: boolean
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
    setSelectedPath,
    preview = true,
    focusEditor = false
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
      if (args.preview === false) {
        return
      }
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
  openFileExplorerFileNode({
    node,
    activeWorktreeId,
    openFile,
    escapesWorktree,
    preview,
    focusEditor
  })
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
  const lastClick = useRef<{
    worktreeId: string | null
    path: string
    fileId?: string
  } | null>(null)
  const openNode = useCallback(
    (node: TreeNode, preview: boolean, focusEditor = false) => {
      const click: NonNullable<typeof lastClick.current> = {
        worktreeId: activeWorktreeId,
        path: node.path
      }
      if (preview) {
        lastClick.current = click
      }
      void activateFileExplorerNode({
        node,
        activeWorktreeId,
        runtimeEnvironmentId,
        openFile: (file, options) => {
          const opened = openFile(file, options)
          if (typeof opened === 'string') {
            click.fileId = opened
          } else if (preview && opened && typeof opened === 'object' && 'then' in opened) {
            void opened.then((fileId) => {
              click.fileId = fileId
            })
          }
          return opened
        },
        toggleDir,
        canToggleDirectories,
        loadDir,
        statPath,
        markPathAsDirectory,
        setSelectedPath,
        preview,
        focusEditor
      })
    },
    [
      activeWorktreeId,
      runtimeEnvironmentId,
      canToggleDirectories,
      loadDir,
      markPathAsDirectory,
      openFile,
      statPath,
      toggleDir,
      setSelectedPath
    ]
  )

  const handleClick = useCallback((node: TreeNode) => openNode(node, true, false), [openNode])
  const handleKeyboardActivate = useCallback((node: TreeNode) => openNode(node, true, true), [openNode])
  const handleDoubleClick = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || node.isDirectory) {
        return
      }
      const click = lastClick.current
      if (click?.worktreeId === activeWorktreeId && click.path === node.path && click.fileId) {
        makePreviewFilePermanent(click.fileId)
      }
      openNode(node, false, true)
    },
    [activeWorktreeId, makePreviewFilePermanent, openNode]
  )

  const handlePreviewNavigate = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || node.isDirectory || node.isSymlink) {
        return
      }
      if (
        !shouldPreviewFileExplorerNavigation(useAppStore.getState(), activeWorktreeId, node.path)
      ) {
        return
      }
      openFileExplorerFileNode({
        node,
        activeWorktreeId,
        openFile,
        preview: true,
        focusEditor: false
      })
    },
    [activeWorktreeId, openFile]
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

  return {
    handleClick,
    handleKeyboardActivate,
    handleDoubleClick,
    handlePreviewNavigate,
    handleWheelCapture
  }
}
