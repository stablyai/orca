import { useSourceControlScope, useSourceControlState } from '../panel/worktree-scope'
import React, { useCallback } from 'react'
import { Copy, ExternalLink, Eye, FolderOpen, Minus, Plus } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { LocalOnlyMenuHint } from '@/components/ui/local-only-menu-hint'
import {
  getRevealInFileManagerLabel,
  getWorkspaceFileRevealOwner,
  revealInFileManager
} from '@/lib/files/os-open/reveal-in-file-manager'
import { isRevealOrEditorOpenBlocked } from '@/lib/files/os-open/local-path-open-guard'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { formatClipboardFilePath } from '@/lib/clipboard/clipboard-file-path'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import type { ConflictResolution } from '../../../../../../shared/source-control/listing/source-control-entry-actions'
import { CONFLICT_RESOLUTION_ICONS, getLocalizedConflictResolutionLabel } from './conflict-label'
import { OpenInContextSubmenu } from '@/components/file-actions/OpenInContextSubmenu'
import { changedFileOpenLabel, editorChangedFileView } from '@/lib/files/open/changed-file-view'
import { ChangedFileOpenIcon } from '@/lib/files/open/ChangedFileOpenIcon'
import { canShowWorkspaceFileBrowserAction } from '@/lib/browser/documents/file-preview'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  sourceControlFileOpenActions,
  sourceControlRouting
} from './source-control-file-open-actions'

type SourceControlEntryContextMenuProps = {
  currentWorktreeId: string
  absolutePath?: string
  relativePath?: string
  /** False for a deleted entry: there is no file for the OS file manager to show. */
  hasWorkingTreeFile: boolean
  connectionId?: string | null
  onView?: () => void
  onStage?: () => void
  onUnstage?: () => void
  discard?: {
    label: string
    icon: React.ComponentType<{ className?: string }>
    onSelect: () => void
  }
  conflictResolutions?: readonly ConflictResolution[]
  onResolveConflict?: (resolution: ConflictResolution) => void
  onRevealInExplorer: (worktreeId: string, absolutePath: string) => void
  onOpenChange?: (open: boolean) => void
  children: React.ReactNode
}

export function SourceControlEntryContextMenu({
  currentWorktreeId,
  absolutePath,
  relativePath,
  hasWorkingTreeFile,
  connectionId,
  onView,
  onStage,
  onUnstage,
  discard,
  conflictResolutions,
  onResolveConflict,
  onRevealInExplorer,
  onOpenChange,
  children
}: SourceControlEntryContextMenuProps): React.JSX.Element {
  const t = useTranslate()
  const scope = useSourceControlScope()
  // Resolve the repo owner; OS reveal cannot distinguish another host's path from an identically named local path.
  const runtimeEnvironmentId = useSourceControlState((s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, currentWorktreeId)
  )
  const revealOwner = useSourceControlState((s) =>
    getWorkspaceFileRevealOwner(s, currentWorktreeId, { connectionId, runtimeEnvironmentId })
  )
  const revealBlocked = isRevealOrEditorOpenBlocked(revealOwner)

  const handleCopyPath = useCallback(() => {
    if (!absolutePath) {
      return
    }
    void copyPathText(formatClipboardFilePath(absolutePath, revealOwner))
  }, [absolutePath, revealOwner])

  const handleCopyRelativePath = useCallback(() => {
    if (!relativePath) {
      return
    }
    void copyPathText(relativePath)
  }, [relativePath])

  const handleRevealInOrcaExplorer = useCallback(() => {
    if (!absolutePath) {
      return
    }
    if (scope && !hasWorkingTreeFile) {
      onView?.()
      return
    }
    onRevealInExplorer(currentWorktreeId, absolutePath)
  }, [absolutePath, currentWorktreeId, hasWorkingTreeFile, onRevealInExplorer, onView, scope])

  const view = absolutePath && hasWorkingTreeFile ? editorChangedFileView(absolutePath) : 'source'
  // Why scope routing: a folder section opens on its repo's host and lands in the folder's pane.
  const fileOpenActions = useCallback(
    () => sourceControlFileOpenActions(sourceControlRouting(scope)),
    [scope]
  )
  const handleOpenPage = useCallback(() => {
    if (absolutePath) {
      fileOpenActions().openInOrcaBrowser(currentWorktreeId, absolutePath)
    }
  }, [absolutePath, currentWorktreeId, fileOpenActions])
  const handleOpenMarkdownPreview = useCallback(() => {
    if (absolutePath && relativePath) {
      fileOpenActions().openMarkdownPreviewFile(currentWorktreeId, absolutePath, relativePath)
    }
  }, [absolutePath, currentWorktreeId, fileOpenActions, relativePath])

  const handleRevealInFileManager = useCallback(() => {
    if (absolutePath) {
      void revealInFileManager(absolutePath, revealOwner)
    }
  }, [absolutePath, revealOwner])

  return (
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onSelect={onView} disabled={!onView}>
          <Eye className="size-3.5" />
          {t('auto.components.right.sidebar.SourceControlEntryContextMenu.a1f2c8d901', 'View')}
        </ContextMenuItem>
        {view === 'page' && absolutePath ? (
          <OpenPageMenuItem
            worktreeId={currentWorktreeId}
            executionHostId={scope?.executionHostId}
            absolutePath={absolutePath}
            onSelect={handleOpenPage}
          />
        ) : null}
        {view === 'markdown' && relativePath ? (
          <ContextMenuItem onSelect={handleOpenMarkdownPreview}>
            <ChangedFileOpenIcon target="markdown-preview" className="size-3.5" />
            {changedFileOpenLabel('markdown-preview', t)}
          </ContextMenuItem>
        ) : null}
        {onResolveConflict && conflictResolutions && conflictResolutions.length > 0 ? (
          <>
            <ContextMenuSeparator />
            {conflictResolutions.map((resolution) => {
              const Icon = CONFLICT_RESOLUTION_ICONS[resolution]
              return (
                <ContextMenuItem key={resolution} onSelect={() => onResolveConflict(resolution)}>
                  <Icon className="size-3.5" />
                  {getLocalizedConflictResolutionLabel(resolution, t)}
                </ContextMenuItem>
              )
            })}
          </>
        ) : onStage || onUnstage || discard ? (
          <ContextMenuSeparator />
        ) : null}
        {onStage && (
          <ContextMenuItem onSelect={onStage}>
            <Plus className="size-3.5" />
            {t('sourceControl.fileMenu.stageChanges', 'Stage Changes')}
          </ContextMenuItem>
        )}
        {onUnstage && (
          <ContextMenuItem onSelect={onUnstage}>
            <Minus className="size-3.5" />
            {t('sourceControl.fileMenu.unstageChanges', 'Unstage Changes')}
          </ContextMenuItem>
        )}
        {discard && (
          <ContextMenuItem variant="destructive" onSelect={discard.onSelect}>
            <discard.icon className="size-3.5" />
            {discard.label}
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={handleCopyPath} disabled={!absolutePath}>
          <Copy className="size-3.5" />
          {t('auto.components.right.sidebar.FileExplorerRow.b5d436aa30', 'Copy Path')}
        </ContextMenuItem>
        <ContextMenuItem onSelect={handleCopyRelativePath} disabled={!relativePath}>
          <Copy className="size-3.5" />
          {t('auto.components.right.sidebar.FileExplorerRow.66a29dde82', 'Copy Relative Path')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <OpenInContextSubmenu
          // A deleted entry has no file for another app to open.
          path={hasWorkingTreeFile ? absolutePath : undefined}
          workspaceId={currentWorktreeId}
          owner={revealOwner}
        />
        <ContextMenuItem
          onSelect={handleRevealInFileManager}
          disabled={!absolutePath || !hasWorkingTreeFile || revealBlocked}
        >
          <ExternalLink className="size-3.5" />
          {getRevealInFileManagerLabel(t)}
          {revealBlocked ? <LocalOnlyMenuHint /> : null}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={handleRevealInOrcaExplorer} disabled={!absolutePath}>
          <FolderOpen className="size-3.5" />
          {t('auto.components.right.sidebar.SourceControl.cc05b2d088', 'Open in File Explorer')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** Mounts with the open menu, so closed rows don't re-check the browser policy on every store update. */
function OpenPageMenuItem({
  worktreeId,
  executionHostId,
  absolutePath,
  onSelect
}: {
  worktreeId: string
  /** A folder section's host, which settles a worktree id that two hosts share. */
  executionHostId: ExecutionHostId | undefined
  absolutePath: string
  onSelect: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const canOpenPage = useSourceControlState((s) =>
    canShowWorkspaceFileBrowserAction(s, worktreeId, absolutePath, executionHostId)
  )
  if (!canOpenPage) {
    return null
  }
  return (
    <ContextMenuItem onSelect={onSelect}>
      <ChangedFileOpenIcon target="orca-browser" className="size-3.5" />
      {changedFileOpenLabel('orca-browser', t)}
    </ContextMenuItem>
  )
}
