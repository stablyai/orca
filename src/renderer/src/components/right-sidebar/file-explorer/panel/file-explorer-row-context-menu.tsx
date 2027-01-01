import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'
import { canWriteFileExplorerNode } from '@/lib/files/explorer/file-explorer-types'
import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'
import React, { useCallback, useRef } from 'react'
import {
  Copy,
  Download,
  ExternalLink,
  Eye,
  File,
  FilePlus,
  Files,
  FolderPlus,
  Globe,
  ListCollapse,
  Pencil,
  Search,
  SquareTerminal,
  Trash2
} from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut
} from '@/components/ui/context-menu'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { useShallow } from '@/store/shallow'
import {
  canShowWorkspaceFileBrowserAction,
  filePreviewKeys,
  openFileInBrowserTab
} from '@/lib/browser/documents/file-preview'
import { useTranslate } from '@/i18n/use-translate'
import { LocalOnlyMenuHint } from '@/components/ui/local-only-menu-hint'
import {
  getRevealInFileManagerLabel,
  getWorkspaceFileRevealOwner,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { OpenInContextSubmenu } from '../../../file-actions/OpenInContextSubmenu'
import type { FileExplorerRowProps } from './FileExplorerRow'
import { focusAfterMenuClose } from './focus-after-menu-close'
import {
  shouldShowCollapseFolderAction,
  shouldShowCopyFileAction,
  shouldShowFindInFolderAction,
  shouldShowOpenInTerminalAction,
  shouldShowRemoteDownloadAction,
  shouldShowViewFileAction
} from './file-explorer-row-action-visibility'
import { copyFileToOsClipboard, downloadRemoteFile } from './file-explorer-row-file-transfer'
import { fileExplorerNodeTabRelativePath } from '../tree/file-explorer-directory-listing'
import {
  resolveExplorerPlacementWorkspaceId,
  useFileExplorerWorkspaceScope
} from './file-explorer-workspace-context'
import { appStoreActions } from '@/store/actions'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const isMac = navigator.userAgent.includes('Mac')

function openExplorerMarkdownPreview(args: {
  node: FileExplorerRowProps['node']
  worktreeId: string
  scopedPlacementId: string | null | undefined
  scopedHostId: ExecutionHostId | undefined
}): void {
  const { node, worktreeId, scopedPlacementId, scopedHostId } = args
  const placementId = resolveExplorerPlacementWorkspaceId(worktreeId, scopedPlacementId)
  appStoreActions.openMarkdownPreview(
    {
      filePath: node.path,
      relativePath: fileExplorerNodeTabRelativePath(node),
      worktreeId,
      // Why never undefined: that would read the file from the default host.
      runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(
        useAppStore.getState(),
        worktreeId,
        scopedHostId
      ),
      language: 'markdown'
    },
    placementId || scopedHostId
      ? {
          ...(placementId ? { placementWorkspaceId: placementId } : {}),
          ...(scopedHostId ? { executionHostId: scopedHostId } : {})
        }
      : undefined
  )
}

type FileExplorerRowContextMenuProps = Pick<
  FileExplorerRowProps,
  | 'node'
  | 'isExpanded'
  | 'deleteShortcutLabel'
  | 'connectionId'
  | 'runtimeDownloadContext'
  | 'canCollapseFolderSubtree'
  | 'targetDir'
  | 'targetDepth'
  | 'selectionSize'
  | 'onViewFile'
  | 'onCopyPaths'
  | 'onStartNew'
  | 'onStartRename'
  | 'onDuplicate'
  | 'onAddFolderAsProject'
  | 'canAddAsProject'
  | 'onOpenInTerminal'
  | 'onRequestDelete'
  | 'onCollapseFolderSubtree'
  | 'onFindInFolder'
> & {
  /** The row that opened the menu; without one the caller moves the keyboard itself. */
  getRow?: () => HTMLElement | null
}

export function FileExplorerRowContextMenu({
  getRow,
  ...props
}: FileExplorerRowContextMenuProps): React.JSX.Element {
  const opensPaneRef = useRef(false)
  return (
    <ContextMenuContent
      className="min-w-64"
      onPointerUpCapture={preventSecondaryMenuSelection}
      onCloseAutoFocus={(e) => {
        // A pane that is still starting gives up the keyboard once anything else takes it.
        focusAfterMenuClose(e, opensPaneRef.current ? undefined : getRow)
        opensPaneRef.current = false
      }}
    >
      <FileExplorerRowActions
        {...props}
        onPaneOpening={() => {
          opensPaneRef.current = true
        }}
      />
    </ContextMenuContent>
  )
}

// Search rows keep the menu shell mounted. Only a mounted portal needs actions and shortcuts.
function FileExplorerRowActions({
  node,
  isExpanded,
  deleteShortcutLabel,
  connectionId,
  runtimeDownloadContext,
  canCollapseFolderSubtree,
  targetDir,
  targetDepth,
  selectionSize,
  onViewFile,
  onCopyPaths,
  onStartNew,
  onStartRename,
  onDuplicate,
  onAddFolderAsProject,
  canAddAsProject,
  onOpenInTerminal,
  onRequestDelete,
  onCollapseFolderSubtree,
  onFindInFolder,
  onPaneOpening
}: Omit<FileExplorerRowContextMenuProps, 'getRow'> & {
  onPaneOpening: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const copyPathShortcutLabel = useOptionalShortcutLabel('fileExplorer.copyPath')
  const copyRelativePathShortcutLabel = useOptionalShortcutLabel('fileExplorer.copyRelativePath')
  const findInFolderShortcutLabel = useOptionalShortcutLabel('sidebar.search.toggle')
  const showRemoteDownloadAction = shouldShowRemoteDownloadAction(
    node,
    connectionId,
    runtimeDownloadContext
  )
  const showCopyFileAction = shouldShowCopyFileAction(node, connectionId, selectionSize)
  const explorerScope = useFileExplorerWorkspaceScope()
  const scopedWorktreeId = explorerScope?.worktreeId
  const scopedHostId = explorerScope?.hostId
  const scopedPlacementId = explorerScope?.placementWorkspaceId
  const { activeWorktreeId, canOpenInOrcaBrowser, revealOwner } = useAppStoreFields(
    filePreviewKeys,
    useShallow((state) => {
      const worktreeId = scopedWorktreeId !== undefined ? scopedWorktreeId : state.activeWorktreeId
      return {
        activeWorktreeId: worktreeId,
        canOpenInOrcaBrowser:
          !node.isDirectory &&
          !!worktreeId &&
          canShowWorkspaceFileBrowserAction(state, worktreeId, node.path, scopedHostId),
        revealOwner: getWorkspaceFileRevealOwner(state, worktreeId, {
          connectionId,
          runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(
            state,
            worktreeId,
            scopedHostId
          ),
          hostId: scopedHostId
        })
      }
    })
  )
  const memberReason = useWorkspaceMemberReason(activeWorktreeId)
  const revealBlocked = isRevealOrEditorOpenBlocked(revealOwner)
  // Why: only opened files save outside projects; main refuses tree edits under an outside folder link.
  const writes = { disabled: !canWriteFileExplorerNode(node), blockedReason: memberReason }
  const handleOpenInOrcaBrowser = useCallback(() => {
    if (!activeWorktreeId) {
      return
    }
    const placementId = resolveExplorerPlacementWorkspaceId(activeWorktreeId, scopedPlacementId)
    const result = openFileInBrowserTab({
      filePath: node.path,
      worktreeId: activeWorktreeId,
      ...(placementId ? { placementWorkspaceId: placementId } : {}),
      ...(scopedHostId ? { fileExecutionHostId: scopedHostId } : {})
    })
    if (result.status === 'unsupported') {
      toast.error(result.message)
      return
    }
    onPaneOpening()
  }, [activeWorktreeId, node.path, onPaneOpening, scopedHostId, scopedPlacementId])
  const handleDownload = useCallback(() => {
    // The runtime serves the bytes; a bare SSH connection id no longer has a route.
    const downloadTarget = runtimeDownloadContext ?? connectionId
    if (!downloadTarget) {
      return
    }
    void downloadRemoteFile(node, downloadTarget)
  }, [connectionId, node, runtimeDownloadContext])
  const handleCopyFile = useCallback(() => {
    void copyFileToOsClipboard(node, connectionId)
  }, [connectionId, node])

  return (
    <>
      <ContextMenuItem {...writes} onSelect={() => onStartNew('file', targetDir, targetDepth)}>
        <FilePlus />
        {t('auto.components.right.sidebar.FileExplorerRow.37c875d827', 'New File')}
      </ContextMenuItem>
      <ContextMenuItem {...writes} onSelect={() => onStartNew('folder', targetDir, targetDepth)}>
        <FolderPlus />
        {t('auto.components.right.sidebar.FileExplorerRow.f61af83316', 'New Folder')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      {showCopyFileAction && (
        <ContextMenuItem onSelect={handleCopyFile}>
          <Copy />
          {t('auto.components.right.sidebar.FileExplorerRow.98a79948b3', 'Copy')}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => onCopyPaths('absolute')}>
        <Copy />
        {selectionSize > 1
          ? t('auto.components.right.sidebar.FileExplorerRow.f9d7ca753d', 'Copy Paths')
          : t('auto.components.right.sidebar.FileExplorerRow.b5d436aa30', 'Copy Path')}
        {copyPathShortcutLabel ? (
          <ContextMenuShortcut>{copyPathShortcutLabel}</ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCopyPaths('relative')}>
        <Copy />
        {selectionSize > 1
          ? t('auto.components.right.sidebar.FileExplorerRow.42e10cbf57', 'Copy Relative Paths')
          : t('auto.components.right.sidebar.FileExplorerRow.66a29dde82', 'Copy Relative Path')}
        {copyRelativePathShortcutLabel ? (
          <ContextMenuShortcut>{copyRelativePathShortcutLabel}</ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
      {!node.isDirectory && (
        <ContextMenuItem {...writes} onSelect={() => onDuplicate(node)}>
          <Files />
          {t('auto.components.right.sidebar.FileExplorerRow.0fec99bfd7', 'Duplicate')}
        </ContextMenuItem>
      )}
      {canAddAsProject && (
        <ContextMenuItem onSelect={onAddFolderAsProject}>
          <FolderPlus />
          {t('auto.components.right.sidebar.FileExplorerRow.1bb9be455c', 'Add as Project...')}
        </ContextMenuItem>
      )}
      {shouldShowOpenInTerminalAction(node, scopedPlacementId, activeWorktreeId) &&
        !memberReason && (
          <ContextMenuItem
            onSelect={() => {
              onPaneOpening()
              onOpenInTerminal()
            }}
          >
            <SquareTerminal />
            {t('auto.components.right.sidebar.FileExplorerRow.e887fa4b2e', 'Open in Terminal')}
          </ContextMenuItem>
        )}
      {shouldShowViewFileAction(node) && (
        <ContextMenuItem onSelect={onViewFile}>
          <File />
          {t('auto.components.right.sidebar.FileExplorerRow.1d8e182c32', 'View File')}
        </ContextMenuItem>
      )}
      {canOpenInOrcaBrowser && (
        <ContextMenuItem onSelect={handleOpenInOrcaBrowser}>
          <Globe />
          {t('auto.components.right.sidebar.FileExplorerRow.dd112c81d2', 'Open in Orca Browser')}
        </ContextMenuItem>
      )}
      {!node.isDirectory && activeWorktreeId && detectLanguage(node.path) === 'markdown' && (
        <ContextMenuItem
          onSelect={() =>
            openExplorerMarkdownPreview({
              node,
              worktreeId: activeWorktreeId,
              scopedPlacementId,
              scopedHostId
            })
          }
        >
          <Eye />
          {t('auto.components.right.sidebar.FileExplorerRow.d87a4c42e1', 'Open Markdown Preview')}
        </ContextMenuItem>
      )}
      {showRemoteDownloadAction && (
        <ContextMenuItem onSelect={handleDownload}>
          <Download />
          {node.isDirectory
            ? t('auto.components.right.sidebar.FileExplorerRow.7ac885bd2f', 'Download Folder')
            : t('auto.components.right.sidebar.FileExplorerRow.c2112579f6', 'Download')}
        </ContextMenuItem>
      )}
      {canCollapseFolderSubtree && shouldShowCollapseFolderAction(node, isExpanded) && (
        <ContextMenuItem onSelect={onCollapseFolderSubtree}>
          <ListCollapse />
          {t('auto.components.right.sidebar.FileExplorerRow.d6a25618aa', 'Collapse Folder')}
        </ContextMenuItem>
      )}
      {shouldShowFindInFolderAction(node) && (
        <ContextMenuItem onSelect={onFindInFolder}>
          <Search />
          {t('auto.components.right.sidebar.FileExplorerRow.0df0e5abac', 'Find in Folder')}
          {findInFolderShortcutLabel ? (
            <ContextMenuShortcut>{findInFolderShortcutLabel}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      )}
      <OpenInContextSubmenu
        path={node.path}
        // Unfollowed folder links list as isDirectory: false, isSymlink: true, so leave their kind unset.
        isDirectory={node.isDirectory ? true : node.isSymlink ? undefined : false}
        workspaceId={activeWorktreeId}
        owner={revealOwner}
      />
      <ContextMenuItem
        disabled={revealBlocked}
        onSelect={() => void revealInFileManager(node.path, revealOwner)}
      >
        <ExternalLink />
        {getRevealInFileManagerLabel(t)}
        {revealBlocked ? <LocalOnlyMenuHint /> : null}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem {...writes} onSelect={() => onStartRename(node)}>
        <Pencil />
        {t('auto.components.right.sidebar.FileExplorerRow.fc747429bf', 'Rename')}
        <ContextMenuShortcut>
          {isMac ? '↩' : t('auto.components.right.sidebar.FileExplorerRow.a06551beee', 'Enter')}
        </ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem variant="destructive" {...writes} onSelect={onRequestDelete}>
        <Trash2 />
        {t('auto.components.right.sidebar.FileExplorerRow.addc01145f', 'Delete')}
        <ContextMenuShortcut>{deleteShortcutLabel}</ContextMenuShortcut>
      </ContextMenuItem>
    </>
  )
}
