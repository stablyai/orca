import { useCallback, useRef } from 'react'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { toast } from 'sonner'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { translate } from '@/i18n/i18n'
import {
  getFileExplorerOwnerUnresolvedMessage,
  requireMatchingFileExplorerOperationRoute
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { fileExplorerNodeTabRelativePath } from '../tree/file-explorer-directory-listing'
import {
  resolveExplorerPlacementWorkspaceId,
  useFileExplorerWorkspaceScope
} from '../panel/file-explorer-workspace-context'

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
      readOnly?: boolean
    },
    options?: {
      preview?: boolean
      suppressActiveRuntimeFallback?: boolean
      focusEditor?: boolean
      placementWorkspaceId?: string
      executionHostId?: ExecutionHostId
    }
  ) => string | Promise<string | undefined>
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
}

type UseFileExplorerHandlersReturn = {
  handleClick: (node: TreeNode) => void
  handleDoubleClick: (node: TreeNode) => void
}

export async function activateFileExplorerNode(args: {
  node: TreeNode
  activeWorktreeId: string | null
  runtimeEnvironmentId?: string | null
  openFile: UseFileExplorerHandlersParams['openFile']
  toggleDir: (worktreeId: string, dirPath: string) => void
  canToggleDirectories?: boolean
  loadDir: UseFileExplorerHandlersParams['loadDir']
  statPath: UseFileExplorerHandlersParams['statPath']
  markPathAsDirectory: (path: string) => void
  setSelectedPath: (path: string) => void
  preview?: boolean
  placementWorkspaceId?: string | null
  hostId?: ExecutionHostId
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
  let fileRuntimeEnvironmentId: string | null
  try {
    const route = requireMatchingFileExplorerOperationRoute(
      activeWorktreeId,
      node.operationOwner,
      args.hostId
    )
    fileRuntimeEnvironmentId = runtimeTargetEnvironmentId(route.target)
  } catch {
    toast.error(getFileExplorerOwnerUnresolvedMessage())
    return
  }
  const placementId = resolveExplorerPlacementWorkspaceId(
    activeWorktreeId,
    args.placementWorkspaceId
  )
  openFile(
    {
      filePath: node.path,
      // Outside-project links use user-named absolute paths so reopening after restart preserves authorization.
      relativePath: escapesWorktree ? node.path : fileExplorerNodeTabRelativePath(node),
      worktreeId: activeWorktreeId,
      runtimeEnvironmentId: fileRuntimeEnvironmentId ?? undefined,
      language: detectLanguage(node.name),
      mode: 'edit'
    },
    {
      preview: args.preview ?? true,
      // Hand focus to the editor even if rich-editor mounting finishes after the row takes browser focus.
      focusEditor: true,
      // Suppress runtime fallback for explicit local opens.
      suppressActiveRuntimeFallback: fileRuntimeEnvironmentId === null,
      ...(placementId ? { placementWorkspaceId: placementId } : {}),
      ...(args.hostId ? { executionHostId: args.hostId } : {})
    }
  )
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
  setSelectedPath
}: UseFileExplorerHandlersParams): UseFileExplorerHandlersReturn {
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedHostId = explorerScope?.hostId
  const scopedPlacementId = explorerScope?.placementWorkspaceId
  const lastClick = useRef<{
    worktreeId: string | null
    path: string
    fileId?: string
  } | null>(null)
  const openNode = useCallback(
    (node: TreeNode, preview: boolean) => {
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
          } else if (preview) {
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
        placementWorkspaceId: scopedPlacementId,
        hostId: scopedHostId
      })
    },
    [
      activeWorktreeId,
      runtimeEnvironmentId,
      canToggleDirectories,
      scopedHostId,
      scopedPlacementId,
      loadDir,
      markPathAsDirectory,
      openFile,
      statPath,
      toggleDir,
      setSelectedPath
    ]
  )

  const handleClick = useCallback((node: TreeNode) => openNode(node, true), [openNode])
  const handleDoubleClick = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || node.isDirectory) {
        return
      }
      const click = lastClick.current
      if (click?.worktreeId === activeWorktreeId && click.path === node.path && click.fileId) {
        makePreviewFilePermanent(click.fileId)
      } else {
        openNode(node, false)
      }
    },
    [activeWorktreeId, makePreviewFilePermanent, openNode]
  )

  return { handleClick, handleDoubleClick }
}
