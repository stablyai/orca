import React, { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { withSharedVisualImages } from '@/components/native-chat/media/visuals/native-chat-visual-share'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { canShowWorkspaceFileBrowserAction } from '@/lib/browser/documents/file-preview'
import { openEditorHtmlPreview } from './panel/open-editor-html-preview'
import { useEditorCopyPathToast } from './panel/use-editor-copy-path-toast'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { exportActiveMarkdownToPdf } from './markdown/export/export-active-markdown'
import type { EditorToggleValue } from './view-mode/EditorViewToggle'
import { EditorPanelShell } from './panel/EditorPanelShell'
import { DiffNavigationProvider } from './diff/review/diff-navigation-context'
import { useWorktreeDiffFileNavigation } from './diff/review/useWorktreeDiffFileNavigation'
import {
  EditorAutoFocusOwnerContext,
  EditorCommandOwnerContext
} from './commands/editor-command-owner-context'
import {
  retirePendingEditorFocusRequest,
  useInvalidateEditorFocusOnOwnershipLoss
} from './commands/pending-editor-focus-request'
import { canUseChangesModeForFile } from './view-mode/editor-panel-file-mode'
import { repoFileHasGitBaseline } from './view-mode/changes-mode-git-baseline'
import { useFolderGitMarkerPresent } from './view-mode/folder-git-marker'
import { getEditorPanelRenderModel } from './panel/editor-panel-render-model'
import { useEditorCmdSaveRequest } from './save/commands/useEditorCmdSaveRequest'
import { useEditorPanelContentState } from './loading/useEditorPanelContentState'
import { useMarkdownPreviewShortcut } from './view-mode/useMarkdownPreviewShortcut'
import { useUntitledFileRename } from './panel/untitled-rename/useUntitledFileRename'
import { extractFrontMatter } from '#shared/markdown/markdown-front-matter'
import { useEditorContentChangeHandler } from './model-lifetime/buffer-text/use-editor-content-change-handler'
import {
  selectEditorPanelGitBranchEntries,
  selectEditorPanelGitStatusEntries
} from './loading/editor-panel-git-entry-selector'
import { createEditorPanelDraftSelector } from './loading/editor-panel-draft-selector'
import {
  copyCurrentEditorMarkdown,
  createCurrentEditorArtifactRequest,
  editorArtifactContentType
} from './panel/editor-artifact-upload'
import { useEditorPanelSave } from './save/commands/useEditorPanelSave'
import { isMarkdownReviewNotesEnabled } from '@/lib/editor/markdown/review-notes/markdown-review-notes-setting'
import { useFileCustomEditors } from '@/store/plugins/file-editors/plugin-custom-editors'
import { applyCustomEditorToggle } from './view-mode/custom-editor-toggle'
import { editorPanelFileActions } from './panel/editor-panel-file-actions'
import { runAfterEditorFramesFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { useEditorPanelReloadFromDisk } from './external-changes/reload-from-disk/useEditorPanelReloadFromDisk'
import { appStoreActions } from '@/store/actions'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'

function EditorPanelInner({
  activeFileId: activeFileIdProp,
  activeViewStateId: activeViewStateIdProp,
  isVisible = true,
  isCmdSaveOwner = isVisible,
  markdownAnnotationsEnabled = true
}: {
  activeFileId?: string | null
  activeViewStateId?: string | null
  isVisible?: boolean
  isCmdSaveOwner?: boolean
  markdownAnnotationsEnabled?: boolean
} = {}): React.JSX.Element | null {
  const openFiles = useAppStoreKey('openFiles')
  const activeFileId = useAppStoreKey(
    'activeFileId',
    (activeFileId) => activeFileIdProp ?? activeFileId
  )
  const activeViewStateId = activeViewStateIdProp ?? activeFileId
  const activeFile = openFiles.find((f) => f.id === activeFileId) ?? null
  const markdownDocumentStateFileId = activeFile
    ? activeFile.mode === 'markdown-preview'
      ? (activeFile.markdownPreviewSourceFileId ?? activeFile.filePath)
      : activeFile.id
    : null
  const activeWorktreeId = activeFile?.worktreeId
  const memberReason = useWorkspaceMemberReason(
    activeWorktreeId && activeFile?.runtimeEnvironmentId !== null ? activeWorktreeId : null
  )
  const canOpenWorkspaceFileBrowser = useAppStore((s) =>
    activeWorktreeId && activeFile
      ? canShowWorkspaceFileBrowserAction(s, activeWorktreeId, activeFile.filePath)
      : false
  )
  const pendingEditorReveal = useAppStoreKey('pendingEditorReveal')
  // Git refreshes for other worktrees must not wake every mounted editor pane.
  const gitStatusEntries = useAppStore((s) =>
    selectEditorPanelGitStatusEntries(s, activeWorktreeId)
  )
  const gitBranchEntries = useAppStore((s) =>
    selectEditorPanelGitBranchEntries(s, activeWorktreeId)
  )
  const markdownViewMode = useAppStoreKey('markdownViewMode')
  const markdownDefaultViewMode = useAppStoreKey('settings', (s) => s?.markdownDefaultViewMode)
  const setMarkdownViewMode = appStoreActions.setMarkdownViewMode
  const markdownRichModeSizeOverridden =
    useAppStoreEntry('markdownRichModeSizeOverride', activeFileId) ?? false
  const editorViewMode = useAppStoreKey('editorViewMode')
  const setEditorViewMode = appStoreActions.setEditorViewMode
  const openMarkdownPreview = appStoreActions.openMarkdownPreview
  const isMarkdownFrontmatterVisible =
    useAppStoreEntry('markdownFrontmatterVisible', markdownDocumentStateFileId || null) ?? true
  const isMarkdownTableOfContentsVisible =
    useAppStoreEntry('markdownTableOfContentsVisible', markdownDocumentStateFileId || null) ?? false
  const editorDraftSelector = useMemo(
    () => createEditorPanelDraftSelector(activeFile),
    [activeFile]
  )
  const editorDrafts = useAppStore(editorDraftSelector)
  const diffDefaultView = useAppStoreKey('settings', (s) => s?.diffDefaultView)
  const customEditors = useFileCustomEditors(activeFileId, activeFile?.filePath)
  const markdownReviewNotesEnabled = useAppStoreKey('settings', (settings) =>
    isMarkdownReviewNotesEnabled(settings)
  )
  const { panelRef, setPanelRef, copiedPathVisible, handleCopyPath } =
    useEditorCopyPathToast(activeFile)
  const sideBySide = diffDefaultView === 'side-by-side'

  const folderGitMarkerPresent = useFolderGitMarkerPresent(activeFile, isVisible)
  const activeFileHasGitBaseline =
    useAppStore((s) => !activeFile || repoFileHasGitBaseline(s, activeFile)) &&
    folderGitMarkerPresent !== false
  const requestedChangesMode =
    !!activeFile &&
    activeFile.mode === 'edit' &&
    activeFileHasGitBaseline &&
    canUseChangesModeForFile(activeFile) &&
    editorViewMode[activeFile.id] === 'changes'
  const { fileContents, diffContents, reloadContent } = useEditorPanelContentState({
    activeFile,
    isChangesMode: requestedChangesMode,
    openFiles,
    gitStatusEntries,
    editorViewMode,
    isVisible
  })
  const { reloadFromDisk } = useEditorPanelReloadFromDisk({
    activeFile,
    fileContents,
    reloadContent,
    isVisible
  })
  const isChangesMode =
    requestedChangesMode &&
    !!activeFile &&
    !fileContents[activeFile.id]?.isBinary &&
    !fileContents[activeFile.id]?.loadError
  const {
    renameDialogFile,
    renameError,
    requestRenameForFile,
    clearRenameError,
    closeRenameDialog,
    handleRenameConfirm
  } = useUntitledFileRename({ openFiles, clearUntitled: appStoreActions.clearUntitled })
  // Unresolved owners must not fall back to this machine’s folder picker.
  const renameDialogFileOffClient = useAppStore(
    (s) =>
      !!renameDialogFile &&
      getRuntimeTargetForFileOwner(
        s,
        renameDialogFile.worktreeId,
        renameDialogFile.runtimeEnvironmentId
      )?.kind !== 'local'
  )

  useMarkdownPreviewShortcut({ activeFile, activeViewStateId, panelRef, openMarkdownPreview })

  const handleContentChangeForFile = useEditorContentChangeHandler({ fileContents, diffContents })

  const handleContentChange = useCallback(
    (content: string) => {
      handleContentChangeForFile(activeFile, content)
    },
    [activeFile, handleContentChangeForFile]
  )

  const handleDirtyStateHint = useCallback(
    (dirty: boolean) => {
      if (activeFile) {
        appStoreActions.markFileDirty(activeFile.id, dirty)
      }
    },
    [activeFile]
  )

  const { handleSave, handleSaveForFile } = useEditorPanelSave({
    activeFile,
    openFiles,
    requestRenameForFile
  })
  const {
    canNavigateWorktreeFile,
    handleNavigateWorktreeFile,
    isWorktreeFileNavigationSurface,
    worktreeFileArrivalReveal
  } = useWorktreeDiffFileNavigation({
    activeFile,
    viewStateId: activeViewStateId,
    requestedChangesMode
  })
  useEditorCmdSaveRequest({
    activeFile,
    openFiles,
    fileContents,
    handleSave,
    enabled: isCmdSaveOwner
  })

  useInvalidateEditorFocusOnOwnershipLoss({
    isOwner: isCmdSaveOwner,
    fileId: activeFile?.id,
    worktreeId: activeFile?.worktreeId,
    viewStateId: activeViewStateId
  })
  if (!activeFile) {
    return null
  }
  // Why: a copy its source can't save back, such as a file larger than its grant saves, shows as read-only.
  const viewedFile =
    (fileContents[activeFile.id]?.readOnly || memberReason) && !activeFile.readOnly
      ? { ...activeFile, readOnly: true }
      : activeFile
  const model = getEditorPanelRenderModel({
    activeFile: viewedFile,
    fileContents,
    editorDrafts,
    gitStatusEntries,
    gitBranchEntries,
    markdownViewMode,
    markdownDefaultViewMode,
    markdownRichModeSizeOverridden,
    isChangesMode,
    hasWorktreeDiffNavigation: canNavigateWorktreeFile,
    hasGitBaseline: activeFileHasGitBaseline,
    canOpenWorkspaceFileBrowser,
    ...customEditors
  })

  const { handleOpenDiffTargetFile, handleOpenMarkdownPreview } = editorPanelFileActions(
    activeFile,
    activeViewStateId,
    model
  )
  const handleOpenPreview = (): void => {
    if (isVisible) {
      void openEditorHtmlPreview(activeFile.id, activeViewStateId)
    }
  }
  const handleEditorToggleChange = (next: EditorToggleValue): void => {
    // Why: leaving a custom editor unmounts its frame, which may still hold debounced edits.
    runAfterEditorFramesFlush(useAppStore.getState(), [activeFile.id], () =>
      applyEditorToggle(next)
    )
  }
  const applyEditorToggle = (next: EditorToggleValue): void => {
    const fileId = activeFile.id
    retirePendingEditorFocusRequest(fileId)
    if (activeFile.mode === 'diff' && model.isMarkdown && next === 'rich') {
      handleOpenDiffTargetFile('rich')
      return
    }
    if (next === 'changes') {
      setEditorViewMode(fileId, 'changes')
      return
    }
    setEditorViewMode(fileId, 'edit')
    const markdownMode = applyCustomEditorToggle(fileId, next, model.customEditors.length > 0)
    if (markdownMode) {
      setMarkdownViewMode(fileId, markdownMode)
    }
  }
  const disableRenameBrowse = Boolean(
    renameDialogFileOffClient ||
    (renameDialogFile ? getConnectionId(renameDialogFile.worktreeId) : null)
  )
  const activeMarkdownDocumentStateFileId = markdownDocumentStateFileId ?? activeFile.id
  const activeFileContent = fileContents[activeFile.id]
  const loadedActiveFileContent =
    activeFileContent && !activeFileContent.isBinary && !activeFileContent.loadError
      ? activeFileContent.content
      : null
  let activeDocumentContent: string | null = null
  if (activeFile.mode === 'markdown-preview') {
    activeDocumentContent =
      editorDrafts[activeMarkdownDocumentStateFileId] ?? loadedActiveFileContent
  } else if (activeFile.mode === 'edit') {
    activeDocumentContent = editorDrafts[activeFile.id] ?? loadedActiveFileContent
  }
  const handleCopyMarkdown =
    !model.isDiffSurface && model.isMarkdown && activeDocumentContent !== null
      ? () => {
          void copyCurrentEditorMarkdown(
            activeFile,
            activeMarkdownDocumentStateFileId,
            activeDocumentContent
          )
        }
      : undefined
  const canShowMarkdownFrontmatterToggle = Boolean(
    model.isMarkdown &&
    (activeFile.mode === 'markdown-preview' || model.mdViewMode !== 'source') &&
    activeDocumentContent &&
    extractFrontMatter(activeDocumentContent)
  )
  const artifactContentType = editorArtifactContentType(activeFile.filePath, model.isMarkdown)
  const createActiveArtifactRequest =
    activeDocumentContent === null || artifactContentType === null
      ? undefined
      : () => {
          const request = createCurrentEditorArtifactRequest(
            activeFile,
            activeMarkdownDocumentStateFileId,
            activeDocumentContent ?? '',
            artifactContentType
          )
          const target = getRuntimeTargetForFileOwner(
            useAppStore.getState(),
            activeFile.worktreeId,
            activeFile.runtimeEnvironmentId
          )
          // A chat visual opened here shares with its images, as from the chat.
          return target
            ? withSharedVisualImages(request, { target, path: activeFile.filePath })
            : Promise.resolve(request)
        }

  return (
    <EditorCommandOwnerContext value={isCmdSaveOwner}>
      <EditorAutoFocusOwnerContext value={isCmdSaveOwner}>
        {/* Split panes need independent bridges between diff editors and header controls. */}
        <DiffNavigationProvider
          canNavigateFile={canNavigateWorktreeFile}
          onNavigateFile={isWorktreeFileNavigationSurface ? handleNavigateWorktreeFile : undefined}
          arrivalReveal={worktreeFileArrivalReveal}
        >
          <EditorPanelShell
            panelRef={setPanelRef}
            activeFile={viewedFile}
            activeViewStateId={activeViewStateId}
            isVisible={isVisible}
            model={model}
            copiedPathVisible={copiedPathVisible}
            showMarkdownTableOfContents={isMarkdownTableOfContentsVisible}
            canShowMarkdownFrontmatterToggle={canShowMarkdownFrontmatterToggle}
            markdownFrontmatterVisible={isMarkdownFrontmatterVisible}
            sideBySide={sideBySide}
            openFiles={openFiles}
            fileContents={fileContents}
            diffContents={diffContents}
            editorDrafts={editorDrafts}
            pendingEditorReveal={pendingEditorReveal}
            renameDialogFile={renameDialogFile}
            renameError={renameError}
            disableRenameBrowse={disableRenameBrowse}
            onCopyPath={() => void handleCopyPath()}
            onCopyMarkdown={handleCopyMarkdown}
            onOpenDiffTargetFile={handleOpenDiffTargetFile}
            onOpenPreview={handleOpenPreview}
            onOpenMarkdownPreview={handleOpenMarkdownPreview}
            onToggleSideBySide={() =>
              void appStoreActions.updateSettings({
                diffDefaultView: sideBySide ? 'inline' : 'side-by-side'
              })
            }
            onEditorToggleChange={handleEditorToggleChange}
            onToggleMarkdownTableOfContents={() =>
              appStoreActions.setMarkdownTableOfContentsVisible(
                activeMarkdownDocumentStateFileId,
                !isMarkdownTableOfContentsVisible
              )
            }
            onToggleMarkdownFrontmatter={() =>
              appStoreActions.setMarkdownFrontmatterVisible(
                activeMarkdownDocumentStateFileId,
                !isMarkdownFrontmatterVisible
              )
            }
            onExportMarkdownToPdf={() =>
              void exportActiveMarkdownToPdf({ fileId: activeFile.id, root: panelRef.current })
            }
            createArtifactRequest={createActiveArtifactRequest}
            onContentChange={handleContentChange}
            onContentChangeForFile={handleContentChangeForFile}
            onDirtyStateHint={handleDirtyStateHint}
            onSave={handleSave}
            onSaveForFile={handleSaveForFile}
            onReloadContent={reloadContent}
            onReloadFromDisk={reloadFromDisk}
            onCloseMarkdownTableOfContents={() =>
              appStoreActions.setMarkdownTableOfContentsVisible(
                activeMarkdownDocumentStateFileId,
                false
              )
            }
            onClearRenameError={clearRenameError}
            onCloseRenameDialog={closeRenameDialog}
            onRenameConfirm={handleRenameConfirm}
            markdownAnnotationsEnabled={markdownAnnotationsEnabled && markdownReviewNotesEnabled}
          />
        </DiffNavigationProvider>
      </EditorAutoFocusOwnerContext>
    </EditorCommandOwnerContext>
  )
}

export default React.memo(EditorPanelInner)
