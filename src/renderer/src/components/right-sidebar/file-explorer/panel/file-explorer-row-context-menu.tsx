import { fileExplorerOwnerReadOnly } from '@/lib/files/explorer/file-explorer-types'
import { preventSecondaryMenuSelection } from '@/components/ui/prevent-secondary-menu-selection'
import React, { useCallback } from 'react'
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
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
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
import { getFileExplorerOperationExecutionHostId } from '@/lib/files/explorer/file-explorer-operation-owner'
import { OpenInContextSubmenu } from '../../../file-actions/OpenInContextSubmenu'
import type { FileExplorerRowProps } from './FileExplorerRow'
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
import { appStoreActions } from '@/store/actions'

const isMac = navigator.userAgent.includes('Mac')

type FileExplorerRowContextMenuProps = Pick<
  FileExplorerRowProps,
  | 'node'
  | 'isExpanded'
  | 'deleteShortcutLabel'
  | 'connectionId'
  | 'sourceWorkspaceId'
  | 'placementWorkspaceId'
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
>

export function FileExplorerRowContextMenu(
  props: FileExplorerRowContextMenuProps
): React.JSX.Element {
  return (
    <ContextMenuContent
      className="min-w-64"
      onPointerUpCapture={preventSecondaryMenuSelection}
      onCloseAutoFocus={(e) => e.preventDefault()}
    >
      <FileExplorerRowActions {...props} />
    </ContextMenuContent>
  )
}

// Search rows keep the menu shell mounted. Only a mounted portal needs actions and shortcuts.
function FileExplorerRowActions({
  node,
  isExpanded,
  deleteShortcutLabel,
  connectionId,
  sourceWorkspaceId,
  placementWorkspaceId,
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
  onFindInFolder
}: FileExplorerRowContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  const openMarkdownPreview = appStoreActions.openMarkdownPreview
  const copyPathShortcutLabel = useShortcutLabel('fileExplorer.copyPath')
  const copyRelativePathShortcutLabel = useShortcutLabel('fileExplorer.copyRelativePath')
  const findInFolderShortcutLabel = useShortcutLabel('sidebar.search.toggle')
  const showRemoteDownloadAction = shouldShowRemoteDownloadAction(
    node,
    connectionId,
    runtimeDownloadContext
  )
  const showCopyFileAction = shouldShowCopyFileAction(node, connectionId, selectionSize)
  const { targetWorktreeId, targetRuntimeEnvironmentId, canOpenInOrcaBrowser, revealOwner } =
    useAppStoreFields(
      filePreviewKeys,
      useShallow((state) => {
        const targetWorktreeId = sourceWorkspaceId ?? state.activeWorktreeId
        const targetRuntimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
          state,
          targetWorktreeId
        )
        return {
          targetWorktreeId,
          targetRuntimeEnvironmentId,
          canOpenInOrcaBrowser:
            !node.isDirectory &&
            !!targetWorktreeId &&
            canShowWorkspaceFileBrowserAction(state, targetWorktreeId, node.path),
          revealOwner: getWorkspaceFileRevealOwner(state, targetWorktreeId, {
            connectionId,
            runtimeEnvironmentId: targetRuntimeEnvironmentId
          })
        }
      })
    )
  const fileExecutionHostId = getFileExplorerOperationExecutionHostId(node.operationOwner)
  const revealBlocked = isRevealOrEditorOpenBlocked(revealOwner)
  // Why: only opened files save outside projects; main refuses tree edits under an outside folder link.
  const writesBlocked =
    node.outsideProject === true || fileExplorerOwnerReadOnly(node.operationOwner)
  const handleOpenInOrcaBrowser = useCallback(() => {
    if (!targetWorktreeId) {
      return
    }
    const result = openFileInBrowserTab({
      filePath: node.path,
      worktreeId: targetWorktreeId,
      ...(fileExecutionHostId ? { fileExecutionHostId } : {}),
      ...(placementWorkspaceId ? { placementWorkspaceId } : {})
    })
    if (result.status === 'unsupported') {
      toast.error(result.message)
    }
  }, [fileExecutionHostId, node.path, placementWorkspaceId, targetWorktreeId])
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
      <ContextMenuItem
        disabled={writesBlocked}
        onSelect={() => onStartNew('file', targetDir, targetDepth)}
      >
        <FilePlus />
        {t('auto.components.right.sidebar.FileExplorerRow.37c875d827', 'New File')}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={writesBlocked}
        onSelect={() => onStartNew('folder', targetDir, targetDepth)}
      >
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
        {copyPathShortcutLabel !== 'Unassigned' ? (
          <ContextMenuShortcut>{copyPathShortcutLabel}</ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
      <ContextMenuItem onSelect={() => onCopyPaths('relative')}>
        <Copy />
        {selectionSize > 1
          ? t('auto.components.right.sidebar.FileExplorerRow.42e10cbf57', 'Copy Relative Paths')
          : t('auto.components.right.sidebar.FileExplorerRow.66a29dde82', 'Copy Relative Path')}
        {copyRelativePathShortcutLabel !== 'Unassigned' ? (
          <ContextMenuShortcut>{copyRelativePathShortcutLabel}</ContextMenuShortcut>
        ) : null}
      </ContextMenuItem>
      {!node.isDirectory && (
        <ContextMenuItem disabled={writesBlocked} onSelect={() => onDuplicate(node)}>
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
      {shouldShowOpenInTerminalAction(node) && (
        <ContextMenuItem onSelect={onOpenInTerminal}>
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
      {!node.isDirectory && targetWorktreeId && detectLanguage(node.path) === 'markdown' && (
        <ContextMenuItem
          onSelect={() =>
            openMarkdownPreview(
              {
                filePath: node.path,
                relativePath: fileExplorerNodeTabRelativePath(node),
                worktreeId: targetWorktreeId,
                runtimeEnvironmentId: targetRuntimeEnvironmentId ?? null,
                language: 'markdown'
              },
              placementWorkspaceId ? { placementWorkspaceId } : undefined
            )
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
          {findInFolderShortcutLabel !== 'Unassigned' ? (
            <ContextMenuShortcut>{findInFolderShortcutLabel}</ContextMenuShortcut>
          ) : null}
        </ContextMenuItem>
      )}
      <OpenInContextSubmenu path={node.path} workspaceId={targetWorktreeId} owner={revealOwner} />
      <ContextMenuItem
        disabled={revealBlocked}
        onSelect={() => void revealInFileManager(node.path, revealOwner)}
      >
        <ExternalLink />
        {getRevealInFileManagerLabel(t)}
        {revealBlocked ? <LocalOnlyMenuHint /> : null}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem disabled={writesBlocked} onSelect={() => onStartRename(node)}>
        <Pencil />
        {t('auto.components.right.sidebar.FileExplorerRow.fc747429bf', 'Rename')}
        <ContextMenuShortcut>
          {isMac ? '↩' : t('auto.components.right.sidebar.FileExplorerRow.a06551beee', 'Enter')}
        </ContextMenuShortcut>
      </ContextMenuItem>
      <ContextMenuItem variant="destructive" disabled={writesBlocked} onSelect={onRequestDelete}>
        <Trash2 />
        {t('auto.components.right.sidebar.FileExplorerRow.addc01145f', 'Delete')}
        <ContextMenuShortcut>{deleteShortcutLabel}</ContextMenuShortcut>
      </ContextMenuItem>
    </>
  )
}
