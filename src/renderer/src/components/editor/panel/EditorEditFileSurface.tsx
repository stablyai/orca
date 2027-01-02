import { useMemo } from 'react'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { UnreadFileSurface } from './UnreadFileSurface'
import { ChangesModeView } from './ChangesModeView'
import { ConflictBanner, ConflictPlaceholderView } from '../conflict-review/ConflictComponents'
import {
  CsvViewer,
  CsvPagedViewer,
  ImageViewer,
  IpynbViewer,
  MermaidViewer,
  MonacoEditor,
  MediaViewer
} from '../editor-lazy-views'
import type { useEditorConflictNavigation } from '../conflict-review/useEditorConflictNavigation'
import { EditorLoadingFallback } from '../loading/EditorLoadingFallback'
import { EditorFileLoadErrorView } from '../loading/EditorFileLoadErrorView'
import { RecoverableRenderErrorBoundary } from '../../error-boundaries/RecoverableRenderErrorBoundary'
import {
  HOST_STARTED,
  USER_RETRY,
  type DiffContent,
  type FileContent,
  type ReloadContentOptions
} from '../loading/editor-panel-content-types'
import { CustomEditorExternalChangeBanner } from '../external-changes/CustomEditorExternalChangeBanner'
import { PluginFileTypeSuggestion } from '../plugin-editors/PluginFileTypeSuggestion'
import { BinaryFileDefaultAppButton } from '../document-media/BinaryFileDefaultAppButton'
import type { useMarkdownDocuments } from '../markdown/documents/useMarkdownDocuments'
import { EditorMarkdownFileSurface } from './EditorMarkdownFileSurface'
import type { MarkdownRenderState } from '../markdown/render-mode/markdown-render-mode'
import type { ActivePluginCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import { PluginEditorSourceFallbackNotice } from '../plugin-editors/PluginEditorNeedsDesktopNotice'
import PluginCustomEditorFrame from '../plugin-editors/PluginCustomEditorFrame'
import PluginBytesCustomEditorSurface from '../plugin-editors/PluginBytesCustomEditorSurface'
import { ExternalFileChangeBanner } from '../external-changes/ExternalFileChangeBanner'
import { isEditorWritableView } from '../save/queue/editor-save-writer-view'
import { matchesPendingEditorReveal } from './pending-editor-reveal-match'

// Retry is a user act: it may start a stopped WSL distro.

const ignoreChange = (_content: string): void => {}
const noopEditorSave = async (_content: string): Promise<boolean> => false

type MarkdownDocumentsController = ReturnType<typeof useMarkdownDocuments>

export function EditorEditFileSurface({
  activeFile,
  viewStateScopeId,
  isVisible = true,
  editorViewStateKey,
  diffViewStateKey,
  pdfViewStateKey,
  pdfPreferenceKey,
  fileContent,
  diffContent,
  editBuffer,
  activeConflictEntry,
  monacoLanguage,
  isMarkdown,
  isMermaid,
  isSvg = false,
  isCsv,
  isNotebook,
  customEditor,
  mdViewMode,
  inlineMarkdownRenderState,
  isChangesMode,
  sideBySide,
  showMarkdownTableOfContents,
  showMarkdownFrontmatter,
  onCloseMarkdownTableOfContents,
  markdownAnnotationsEnabled,
  pendingEditorReveal,
  markdownDocuments,
  getConflictNavigation,
  getMarkdownSourceLineOffset,
  handleContentChange,
  handleDirtyStateHint,
  handleSave,
  reloadContent
}: {
  activeFile: OpenFile
  viewStateScopeId: string
  isVisible?: boolean
  editorViewStateKey: string
  diffViewStateKey: string
  pdfViewStateKey: string
  pdfPreferenceKey: string
  fileContent: FileContent | undefined
  diffContent: DiffContent | undefined
  editBuffer: string | undefined
  activeConflictEntry: GitStatusEntry | null
  monacoLanguage: string
  isMarkdown: boolean
  isMermaid: boolean
  isSvg?: boolean
  isCsv: boolean
  isNotebook: boolean
  customEditor?: ActivePluginCustomEditor | null
  mdViewMode: MarkdownViewMode
  inlineMarkdownRenderState: MarkdownRenderState | null
  isChangesMode: boolean
  sideBySide: boolean
  showMarkdownTableOfContents: boolean
  showMarkdownFrontmatter: boolean
  onCloseMarkdownTableOfContents: () => void
  markdownAnnotationsEnabled: boolean
  pendingEditorReveal: PendingEditorReveal | null
  markdownDocuments: MarkdownDocumentsController
  getConflictNavigation: ReturnType<typeof useEditorConflictNavigation>
  getMarkdownSourceLineOffset: (frontMatterRaw: string) => number
  handleContentChange: (content: string) => void
  handleDirtyStateHint: (dirty: boolean) => void
  handleSave: (content: string) => Promise<boolean>
  reloadContent: (file: OpenFile, options?: ReloadContentOptions) => void
}): React.JSX.Element {
  const t = useTranslate()
  const viewStateOwner = useMemo(
    () => ({ fileId: activeFile.id, tabId: viewStateScopeId }),
    [activeFile.id, viewStateScopeId]
  )
  if (activeFile.conflict?.kind === 'conflict-placeholder') {
    return <ConflictPlaceholderView file={activeFile} />
  }
  if (!fileContent) {
    return (
      <UnreadFileSurface
        unsavedText={editBuffer}
        worktreeId={activeFile.worktreeId}
        viewStateOwner={viewStateOwner}
      />
    )
  }
  if (fileContent.csvPreview) {
    return (
      <CsvPagedViewer
        key={activeFile.id}
        file={fileContent.csvPreview}
        preferenceKey={pdfPreferenceKey}
        filePath={activeFile.filePath}
        viewStateKey={`${editorViewStateKey}:csv`}
        viewStateOwner={viewStateOwner}
        onReload={() => reloadContent(activeFile)}
      />
    )
  }
  if (fileContent.loadError) {
    return (
      <UnreadFileSurface
        unsavedText={editBuffer}
        worktreeId={activeFile.worktreeId}
        viewStateOwner={viewStateOwner}
      >
        <EditorFileLoadErrorView
          message={fileContent.loadError}
          code={fileContent.loadErrorCode}
          worktreeId={activeFile.worktreeId}
          onRetry={() => reloadContent(activeFile, USER_RETRY)}
          onHostStarted={() => reloadContent(activeFile, HOST_STARTED)}
        />
      </UnreadFileSurface>
    )
  }
  if (customEditor?.contentKind === 'bytes') {
    return (
      <PluginBytesCustomEditorSurface
        key={`${viewStateScopeId}\u0000${activeFile.id}\u0000${customEditor.key}`}
        editor={customEditor}
        file={activeFile}
        fileContent={fileContent}
        onSave={handleSave}
        reloadContent={reloadContent}
        viewStateKey={`${editorViewStateKey}:plugin-editor:${customEditor.key}`}
        viewStateOwner={viewStateOwner}
        isVisible={isVisible}
      />
    )
  }
  if (fileContent.isBinary) {
    if (fileContent.mediaUrl && !fileContent.isImage) {
      return (
        <MediaViewer
          key={`${viewStateScopeId}\u0000${fileContent.mediaUrl}`}
          worktreeId={activeFile.worktreeId}
          src={fileContent.mediaUrl}
          mimeType={fileContent.mimeType ?? 'video/mp4'}
          filePath={activeFile.filePath}
          playbackCacheKey={pdfViewStateKey}
          viewStateOwner={viewStateOwner}
          source={fileContent.byteSource}
        />
      )
    }
    if (fileContent.isImage) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <Collapse open={activeFile.externalMutation === 'changed'}>
            <ExternalFileChangeBanner
              file={activeFile}
              currentContent=""
              reloadContent={reloadContent}
              binary
            />
          </Collapse>
          <div className="min-h-0 flex-1">
            <ImageViewer
              content={fileContent.content}
              src={fileContent.mediaUrl}
              byteSize={fileContent.size}
              filePath={activeFile.filePath}
              mimeType={fileContent.mimeType}
              preferenceKey={pdfPreferenceKey}
              scrollCacheKey={pdfViewStateKey}
              panZoomCacheKey={pdfViewStateKey}
              viewStateOwner={viewStateOwner}
              focusPane={{ file: activeFile, viewStateId: viewStateScopeId }}
              editFileId={isEditorWritableView(activeFile) ? activeFile.id : null}
            />
          </div>
        </div>
      )
    }
    return (
      <div className="flex h-full flex-col">
        <PluginEditorSourceFallbackNotice fileId={activeFile.id} filePath={activeFile.filePath} />
        <PluginFileTypeSuggestion filePath={activeFile.filePath} />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
          {t('auto.components.editor.EditorContent.b9de81ba52', 'Binary file — cannot display')}
          {fileContent.byteSource && (
            <BinaryFileDefaultAppButton key={activeFile.id} source={fileContent.byteSource} />
          )}
        </div>
      </div>
    )
  }

  const currentContent = editBuffer ?? fileContent.content
  const externalChangeBanner = (
    <CustomEditorExternalChangeBanner
      open={activeFile.externalMutation === 'changed'}
      file={activeFile}
      currentContent={currentContent}
      reloadContent={reloadContent}
    />
  )

  if (isChangesMode) {
    // An empty left side on a failed read would offer to revert the entire draft.
    const changesView = diffContent?.loadError ? (
      <UnreadFileSurface unsavedText={editBuffer}>
        <EditorFileLoadErrorView
          message={diffContent.loadError}
          worktreeId={activeFile.worktreeId}
          onRetry={() => reloadContent(activeFile, { ...USER_RETRY, retryChanges: true })}
          onHostStarted={() => reloadContent(activeFile, { ...HOST_STARTED, retryChanges: true })}
        />
      </UnreadFileSurface>
    ) : (
      <ChangesModeView
        activeFile={activeFile}
        dc={diffContent}
        modifiedContent={currentContent}
        hasEditBuffer={editBuffer !== undefined}
        activeConflictEntry={activeConflictEntry}
        resolvedLanguage={monacoLanguage}
        sideBySide={sideBySide}
        viewStateScopeId={viewStateScopeId}
        diffViewStateKey={diffViewStateKey}
        onContentChange={handleContentChange}
        onSave={isMarkdown ? markdownDocuments.mdSave : handleSave}
      />
    )
    // Keep a stable flex-column wrapper so async banners never remount ChangesModeView.
    return (
      <div className="flex flex-1 min-h-0 flex-col">
        {externalChangeBanner}
        {diffContent?.loadError ? (
          <ConflictBanner file={activeFile} entry={activeConflictEntry} />
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col">{changesView}</div>
      </div>
    )
  }

  // Remount per pane/path so cleanup snapshots scroll instead of reusing an instance across files.
  const monacoRemountKey = `${viewStateScopeId}\u0000${activeFile.filePath}`
  const matchedReveal = matchesPendingEditorReveal(
    pendingEditorReveal,
    activeFile,
    viewStateScopeId
  )
    ? pendingEditorReveal
    : null
  const monacoEditor = (
    // Contain Monaco initialization errors to this pane; retry remounts the editor.
    <RecoverableRenderErrorBoundary
      boundaryId="editor.monaco"
      surface="code-editor"
      resetKey={monacoRemountKey}
    >
      <MonacoEditor
        fallback={<EditorLoadingFallback />}
        key={monacoRemountKey}
        fileId={activeFile.id}
        filePath={activeFile.filePath}
        noteSource={activeFile}
        viewStateKey={editorViewStateKey}
        viewStateId={viewStateScopeId}
        relativePath={activeFile.relativePath}
        content={currentContent}
        language={monacoLanguage}
        readOnly={activeFile.readOnly === true}
        liveTail={activeFile.liveTail === true}
        onContentChange={activeFile.readOnly === true ? ignoreChange : handleContentChange}
        onSave={
          activeFile.readOnly === true
            ? noopEditorSave
            : isMarkdown
              ? markdownDocuments.mdSave
              : handleSave
        }
        worktreeId={activeFile.worktreeId}
        markdownAnnotationsEnabled={markdownAnnotationsEnabled && isMarkdown}
        conflictDecorationsEnabled={activeFile.conflict?.conflictStatus === 'unresolved'}
        revealLine={matchedReveal?.line}
        revealColumn={matchedReveal?.column}
        revealMatchLength={matchedReveal?.matchLength}
        markdownDocuments={isMarkdown ? markdownDocuments.markdownDocuments : undefined}
      />
    </RecoverableRenderErrorBoundary>
  )

  const editorSurface = customEditor ? (
    <PluginCustomEditorFrame
      key={`${viewStateScopeId}\u0000${activeFile.id}\u0000${customEditor.key}`}
      editor={customEditor}
      fileId={activeFile.id}
      viewStateKey={`${editorViewStateKey}:plugin-editor:${customEditor.key}`}
      viewStateOwner={viewStateOwner}
      content={currentContent}
      readOnly={activeFile.readOnly === true}
      onContentChange={handleContentChange}
      onSave={handleSave}
      onDirtyHint={handleDirtyStateHint}
      visible={isVisible}
    />
  ) : isMarkdown ? (
    <EditorMarkdownFileSurface
      activeFile={activeFile}
      viewStateScopeId={viewStateScopeId}
      editorViewStateKey={editorViewStateKey}
      currentContent={currentContent}
      mdViewMode={mdViewMode}
      inlineMarkdownRenderState={inlineMarkdownRenderState}
      showMarkdownTableOfContents={showMarkdownTableOfContents}
      showMarkdownFrontmatter={showMarkdownFrontmatter}
      onCloseMarkdownTableOfContents={onCloseMarkdownTableOfContents}
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      markdownDocuments={markdownDocuments}
      getMarkdownSourceLineOffset={getMarkdownSourceLineOffset}
      handleContentChange={handleContentChange}
      handleDirtyStateHint={handleDirtyStateHint}
      monacoEditor={monacoEditor}
      isContentStale={fileContent.isStale === true}
    />
  ) : isSvg && mdViewMode === 'rich' ? (
    <ImageViewer
      key={activeFile.id}
      svgSource={currentContent}
      filePath={activeFile.filePath}
      mimeType="image/svg+xml"
      panZoomCacheKey={`${editorViewStateKey}:svg`}
      viewStateOwner={viewStateOwner}
    />
  ) : isMermaid && mdViewMode === 'rich' ? (
    <MermaidViewer
      key={activeFile.id}
      content={currentContent}
      scrollCacheKey={`${editorViewStateKey}:mermaid-diagram`}
    />
  ) : isCsv && mdViewMode === 'rich' ? (
    <CsvViewer
      key={activeFile.id}
      content={currentContent}
      filePath={activeFile.filePath}
      worktreeId={activeFile.worktreeId}
      runtimeEnvironmentId={activeFile.runtimeEnvironmentId}
      preferenceKey={pdfPreferenceKey}
      viewStateKey={`${editorViewStateKey}:csv`}
      focusPane={{ file: activeFile, viewStateId: viewStateScopeId }}
      viewStateOwner={viewStateOwner}
      isDirty={activeFile.isDirty}
      onDirtyStateHint={activeFile.readOnly ? undefined : handleDirtyStateHint}
      onContentChange={activeFile.readOnly ? undefined : handleContentChange}
      onSave={activeFile.readOnly ? undefined : handleSave}
    />
  ) : isNotebook && mdViewMode === 'rich' ? (
    <IpynbViewer
      key={`${viewStateScopeId}\u0000${activeFile.id}`}
      content={currentContent}
      fileId={activeFile.id}
      filePath={activeFile.filePath}
      worktreeId={activeFile.worktreeId}
      viewStateId={viewStateScopeId}
      scrollCacheKey={`${editorViewStateKey}:notebook`}
      reveal={matchedReveal}
      onContentChange={handleContentChange}
      onDirtyStateHint={handleDirtyStateHint}
      onSave={handleSave}
    />
  ) : (
    monacoEditor
  )

  return (
    <div className="flex flex-1 min-h-0 flex-col">
      {externalChangeBanner}
      {customEditor ? null : (
        <PluginEditorSourceFallbackNotice fileId={activeFile.id} filePath={activeFile.filePath} />
      )}
      {customEditor ? null : (
        <PluginFileTypeSuggestion
          filePath={activeFile.filePath}
          purpose={monacoLanguage === 'plaintext' ? 'open' : 'editor'}
        />
      )}
      <ConflictBanner
        file={activeFile}
        entry={activeConflictEntry}
        conflictNavigation={
          activeFile.conflict
            ? getConflictNavigation(activeFile, currentContent, viewStateScopeId)
            : undefined
        }
      />
      <div className="min-h-0 flex-1 relative">{editorSurface}</div>
    </div>
  )
}
