import { Suspense, useCallback, useEffect, useState, type JSX, type Ref } from 'react'
import type { ArtifactRequestSource } from '@/components/artifacts/artifact-publish-flow'
import { useAppStore } from '@/store/index'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { EditableMonacoProvider } from '../monaco/editable-monaco-context'
import { EditorContent } from '../EditorContent'
import { EditorPanelHeader } from './header/EditorPanelHeader'
import { NotesViewTabContext } from '../review-note-delivery/notes-placement-workspace'
import { UntitledFileRenameDialog } from './untitled-rename/UntitledFileRenameDialog'
import type { getEditorPanelRenderModel } from './editor-panel-render-model'
import type { DiffContent, FileContent } from '../loading/editor-panel-content-types'
import type { EditorToggleValue } from '../view-mode/EditorViewToggle'
import { shouldShowEditorPanelHeader } from './header/editor-header'
import { getUntitledFileRoot } from './untitled-rename/untitled-file-rename-path'
import { EditorLoadingFallback } from '../loading/EditorLoadingFallback'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { EditorReloadUi } from '../external-changes/reload-from-disk/editor-reload-from-disk-feedback'
import { installMonacoDiffChangeNavigationShortcut } from '../commands/editor-shortcuts'
import { useDiffNavigation } from '../diff/review/diff-navigation-context'

type EditorPanelRenderModel = ReturnType<typeof getEditorPanelRenderModel>

function assignPanelRef(ref: Ref<HTMLDivElement>, node: HTMLDivElement | null): void {
  if (typeof ref === 'function') {
    ref(node)
    return
  }
  if (ref) {
    ref.current = node
  }
}

type EditorPanelShellProps = {
  panelRef: Ref<HTMLDivElement>
  activeFile: OpenFile
  activeViewStateId: string | null | undefined
  isVisible: boolean
  model: EditorPanelRenderModel
  copiedPathVisible: boolean
  showMarkdownTableOfContents: boolean
  canShowMarkdownFrontmatterToggle: boolean
  markdownFrontmatterVisible: boolean
  sideBySide: boolean
  openFiles: OpenFile[]
  fileContents: Record<string, FileContent>
  diffContents: Record<string, DiffContent>
  editorDrafts: Record<string, string>
  pendingEditorReveal: ReturnType<typeof useAppStore.getState>['pendingEditorReveal']
  renameDialogFile: OpenFile | null
  renameError: string | null
  disableRenameBrowse: boolean
  onCopyPath: () => void
  onCopyMarkdown?: () => void
  onOpenDiffTargetFile: (preferredMarkdownViewMode?: 'rich') => void
  onOpenPreview: () => void
  onOpenMarkdownPreview: () => void
  onToggleSideBySide: () => void
  onEditorToggleChange: (next: EditorToggleValue) => void
  onToggleMarkdownTableOfContents: () => void
  onToggleMarkdownFrontmatter: () => void
  onExportMarkdownToPdf: () => void
  createArtifactRequest?: ArtifactRequestSource
  onContentChange: (content: string) => void
  onContentChangeForFile: (file: OpenFile, content: string) => void
  onDirtyStateHint: (dirty: boolean) => void
  onSave: (content: string) => Promise<boolean>
  onSaveForFile: (file: OpenFile, content: string) => Promise<boolean>
  onReloadContent: (file: OpenFile) => void
  onReloadFromDisk: (ui?: EditorReloadUi) => void
  onCloseMarkdownTableOfContents: () => void
  onClearRenameError: () => void
  onCloseRenameDialog: () => void
  onRenameConfirm: (newRelPath: string) => Promise<void>
  markdownAnnotationsEnabled: boolean
}

export function EditorPanelShell({
  panelRef,
  activeFile,
  activeViewStateId,
  isVisible,
  model,
  copiedPathVisible,
  showMarkdownTableOfContents,
  canShowMarkdownFrontmatterToggle,
  markdownFrontmatterVisible,
  sideBySide,
  openFiles,
  fileContents,
  diffContents,
  editorDrafts,
  pendingEditorReveal,
  renameDialogFile,
  renameError,
  disableRenameBrowse,
  onCopyPath,
  onCopyMarkdown,
  onOpenDiffTargetFile,
  onOpenPreview,
  onOpenMarkdownPreview,
  onToggleSideBySide,
  onEditorToggleChange,
  onToggleMarkdownTableOfContents,
  onToggleMarkdownFrontmatter,
  onExportMarkdownToPdf,
  createArtifactRequest,
  onContentChange,
  onContentChangeForFile,
  onDirtyStateHint,
  onSave,
  onSaveForFile,
  onReloadContent,
  onReloadFromDisk,
  onCloseMarkdownTableOfContents,
  onClearRenameError,
  onCloseRenameDialog,
  onRenameConfirm,
  markdownAnnotationsEnabled
}: EditorPanelShellProps): JSX.Element {
  const [rootNode, setRootNode] = useState<HTMLDivElement | null>(null)
  const { goToNextDiff, goToPreviousDiff, goToNextChangedFile, goToPreviousChangedFile } =
    useDiffNavigation()
  const setRootRef = useCallback(
    (node: HTMLDivElement | null): void => {
      assignPanelRef(panelRef, node)
      setRootNode(node)
    },
    [panelRef]
  )

  useEffect(() => {
    // Why: binary and no-text worktree files mount no Monaco diff editor, so the panel root carries F7/Shift+F7 instead.
    if (!rootNode || !model.hasWorktreeDiffNavigation || model.isChangesMode) {
      return
    }
    return installMonacoDiffChangeNavigationShortcut({
      getContainerDomNode: () => rootNode,
      navigate: (direction) => {
        if (direction === 'next') {
          goToNextDiff()
        } else {
          goToPreviousDiff()
        }
      },
      navigateFile: (direction) => {
        if (direction === 'next') {
          goToNextChangedFile()
        } else {
          goToPreviousChangedFile()
        }
      }
    })
  }, [
    goToNextChangedFile,
    goToNextDiff,
    goToPreviousChangedFile,
    goToPreviousDiff,
    model.hasWorktreeDiffNavigation,
    model.isChangesMode,
    rootNode
  ])

  const panel = (
    <div ref={setRootRef} className="flex flex-col flex-1 min-w-0 min-h-0">
      {shouldShowEditorPanelHeader(activeFile, model.isCombinedDiff) && (
        <EditorPanelHeader
          activeFile={activeFile}
          copiedPathVisible={copiedPathVisible}
          isSingleDiff={model.isSingleDiff}
          isDiffSurface={model.isDiffSurface}
          hasWorktreeDiffNavigation={model.hasWorktreeDiffNavigation}
          isMarkdown={model.isMarkdown}
          isCsv={model.isCsv}
          isNotebook={model.isNotebook}
          isSvg={model.isSvg}
          customEditorTitles={model.customEditorTitles}
          hasEditorToggle={model.hasEditorToggle}
          availableEditorToggleModes={model.availableEditorToggleModes}
          effectiveToggleValue={model.effectiveToggleValue}
          canOpenPreview={model.canOpenPreview}
          canShowMarkdownPreview={model.canShowMarkdownPreview}
          canShowMarkdownTableOfContents={model.canShowMarkdownTableOfContents}
          isMarkdownTableOfContentsDisabled={model.isMarkdownTableOfContentsDisabled}
          shouldShowMarkdownExportAction={model.shouldShowMarkdownExportAction}
          canExportMarkdownToPdf={model.canExportMarkdownToPdf}
          showMarkdownTableOfContents={showMarkdownTableOfContents}
          canShowMarkdownFrontmatterToggle={canShowMarkdownFrontmatterToggle}
          markdownFrontmatterVisible={markdownFrontmatterVisible}
          sideBySide={sideBySide}
          openFileState={model.openFileState}
          executableBitChange={model.executableBitChange}
          onCopyPath={onCopyPath}
          onCopyMarkdown={onCopyMarkdown}
          onOpenDiffTargetFile={onOpenDiffTargetFile}
          onOpenPreview={onOpenPreview}
          onOpenMarkdownPreview={onOpenMarkdownPreview}
          onToggleSideBySide={onToggleSideBySide}
          onEditorToggleChange={onEditorToggleChange}
          onToggleMarkdownTableOfContents={onToggleMarkdownTableOfContents}
          onToggleMarkdownFrontmatter={onToggleMarkdownFrontmatter}
          onExportMarkdownToPdf={onExportMarkdownToPdf}
          createArtifactRequest={createArtifactRequest}
          onReloadFromDisk={onReloadFromDisk}
        />
      )}
      <Suspense fallback={<EditorLoadingFallback />}>
        <EditorContent
          activeFile={activeFile}
          isVisible={isVisible}
          viewStateScopeId={activeViewStateId ?? activeFile.id}
          fileContents={fileContents}
          diffContents={diffContents}
          editBuffers={editorDrafts}
          openFiles={openFiles}
          worktreeEntries={model.worktreeEntries}
          resolvedLanguage={model.resolvedLanguage}
          isMarkdown={model.isMarkdown}
          isMermaid={model.isMermaid}
          isSvg={model.isSvg}
          isCsv={model.isCsv}
          isNotebook={model.isNotebook}
          customEditor={model.activeCustomEditor}
          mdViewMode={model.mdViewMode}
          inlineMarkdownRenderState={model.inlineMarkdownRenderState}
          isChangesMode={model.isChangesMode}
          sideBySide={sideBySide}
          pendingEditorReveal={pendingEditorReveal}
          handleContentChange={onContentChange}
          handleContentChangeForFile={onContentChangeForFile}
          handleDirtyStateHint={onDirtyStateHint}
          handleSave={onSave}
          handleSaveForFile={onSaveForFile}
          reloadContent={onReloadContent}
          showMarkdownTableOfContents={showMarkdownTableOfContents}
          showMarkdownFrontmatter={markdownFrontmatterVisible}
          onCloseMarkdownTableOfContents={onCloseMarkdownTableOfContents}
          markdownAnnotationsEnabled={markdownAnnotationsEnabled}
        />
      </Suspense>
      <UntitledFileRenameDialog
        open={renameDialogFile !== null}
        currentName={renameDialogFile?.relativePath ?? ''}
        worktreePath={
          renameDialogFile
            ? getUntitledFileRoot(
                renameDialogFile,
                findFirstIndexedWorktree(
                  selectWorktreesByRepo(useAppStore.getState()),
                  renameDialogFile.worktreeId
                )?.path
              )
            : ''
        }
        disableBrowse={disableRenameBrowse}
        externalError={renameError}
        onClearExternalError={onClearRenameError}
        onClose={onCloseRenameDialog}
        onConfirm={onRenameConfirm}
      />
    </div>
  )
  return (
    <NotesViewTabContext value={activeViewStateId}>
      <EditableMonacoProvider>{panel}</EditableMonacoProvider>
    </NotesViewTabContext>
  )
}
