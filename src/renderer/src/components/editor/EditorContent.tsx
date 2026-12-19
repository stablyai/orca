import { useMemo } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import { DIFF_COMMENT_OWNER_INPUTS } from '@/store/slices/diff-comments/worktree-diff-comments-selector'
import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { GitGraphTab } from './git-graph/git-graph-tab'
import { PullRequestTab } from '../right-sidebar/checks-panel/ChecksPanel'
import type { ActivePluginCustomEditor } from '@/store/plugins/file-editors/plugin-custom-editors'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../shared/git/status/git-status-types'
import { CheckRunDetailsPanel } from './check-details/panel/CheckRunDetailsPanel'
import { CombinedDiffViewer, MarkdownPreview } from './editor-lazy-views'
import { EditorConflictReviewSurface } from './conflict-review/EditorConflictReviewSurface'
import { getDiffViewerModelKey } from './diff/monaco-view/diff-monaco-model-disposal'
import { EditorDiffFileSurface } from './panel/EditorDiffFileSurface'
import { EditorEditFileSurface } from './panel/EditorEditFileSurface'
import { EditorFileLoadErrorView } from './loading/EditorFileLoadErrorView'
import { MarkdownPreviewSizeGate } from './markdown-preview/render-tree/MarkdownPreviewSizeGate'
import { markdownPreviewContent } from './markdown-preview/markdown-preview-content'
import {
  HOST_STARTED,
  USER_RETRY,
  type FileContent,
  type ReloadContentOptions
} from './loading/editor-panel-content-types'
import { buildFileViewPreferenceKey as buildPdfScalePreferenceKey } from './view-mode/file-view-preference-storage'
import { useTranslate } from '@/i18n/use-translate'
import { useEditorConflictNavigation } from './conflict-review/useEditorConflictNavigation'
import { useMarkdownDocuments } from './markdown/documents/useMarkdownDocuments'
import type { MarkdownRenderState } from './markdown/render-mode/markdown-render-mode'
import { appStoreActions } from '@/store/actions'

// Floating tabs have no note store. Only a workspace containing this local file can own its notes.
function useMarkdownReviewFile(file: OpenFile, enabled: boolean): OpenFile | null {
  const select = useMemo(() => {
    if (!enabled || !isFloatingWorkspaceId(file.worktreeId)) {
      return () => (enabled ? file : null)
    }
    if (file.runtimeEnvironmentId || file.externalSshTargetId || file.terminalArtifactGrantId) {
      return () => null
    }
    let inputs: unknown[] | undefined
    let result: OpenFile | null = null
    return (state: AppState) => {
      if (inputs && DIFF_COMMENT_OWNER_INPUTS.every((key, i) => state[key] === inputs?.[i])) {
        return result
      }
      inputs = DIFF_COMMENT_OWNER_INPUTS.map((key) => state[key])
      const route = findWorkspaceFileRoute(state, 'local', file.filePath)
      result = route
        ? { ...file, worktreeId: route.worktreeId, relativePath: route.relativePath }
        : null
      return result
    }
  }, [file, enabled])
  return useAppStore(select)
}

// Retry is a user act: it may start a stopped WSL distro.

const noopCloseMarkdownTableOfContents = (): void => {}

export function getMarkdownSourceLineOffset(frontMatterRaw: string): number {
  let offset = 0
  for (let index = 0; index < frontMatterRaw.length; index++) {
    const code = frontMatterRaw.charCodeAt(index)
    if (code === 13) {
      offset++
      if (frontMatterRaw.charCodeAt(index + 1) === 10) {
        index++
      }
      continue
    }
    if (code === 10) {
      offset++
    }
  }
  return offset
}

export function EditorContent({
  activeFile,
  viewStateScopeId,
  isVisible = true,
  fileContents,
  diffContents,
  editBuffers,
  openFiles,
  worktreeEntries,
  resolvedLanguage,
  isMarkdown,
  isMermaid,
  isSvg = false,
  isCsv,
  isNotebook,
  customEditor = null,
  mdViewMode,
  inlineMarkdownRenderState,
  isChangesMode,
  sideBySide,
  showMarkdownTableOfContents = false,
  showMarkdownFrontmatter = false,
  onCloseMarkdownTableOfContents = noopCloseMarkdownTableOfContents,
  markdownAnnotationsEnabled = true,
  pendingEditorReveal,
  handleContentChange,
  handleContentChangeForFile,
  handleDirtyStateHint,
  handleSave,
  handleSaveForFile,
  reloadContent
}: {
  activeFile: OpenFile
  viewStateScopeId: string
  isVisible?: boolean
  fileContents: Record<string, FileContent>
  diffContents: Record<string, GitDiffResult>
  editBuffers: Record<string, string>
  openFiles: OpenFile[]
  worktreeEntries: GitStatusEntry[]
  resolvedLanguage: string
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
  showMarkdownTableOfContents?: boolean
  showMarkdownFrontmatter?: boolean
  onCloseMarkdownTableOfContents?: () => void
  markdownAnnotationsEnabled?: boolean
  pendingEditorReveal: PendingEditorReveal | null
  handleContentChange: (content: string) => void
  handleContentChangeForFile: (file: OpenFile, content: string) => void
  handleDirtyStateHint: (dirty: boolean) => void
  handleSave: (content: string) => Promise<boolean>
  handleSaveForFile: (file: OpenFile, content: string) => Promise<boolean>
  reloadContent: (file: OpenFile, options?: ReloadContentOptions) => void
}): React.JSX.Element {
  const t = useTranslate()
  const editorViewStateKey =
    viewStateScopeId === activeFile.id
      ? activeFile.id
      : `${activeFile.filePath}::${viewStateScopeId}`
  const diffViewStateKey = getDiffViewerModelKey(activeFile.id, viewStateScopeId)
  const markdownPreviewViewStateKey =
    viewStateScopeId === activeFile.id
      ? `${activeFile.id}:preview`
      : `${activeFile.id}::${viewStateScopeId}:preview`
  // Why: only the single-pane edit path gets PDF scroll memory — diff and conflict review mount several viewers on one path.
  const pdfViewStateKey =
    viewStateScopeId === activeFile.id
      ? `${activeFile.id}:pdf`
      : `${activeFile.filePath}::${viewStateScopeId}:pdf`
  // Scope durable PDF zoom by owner: identical paths can belong to different worktrees or remote hosts.
  const pdfPreferenceKey = buildPdfScalePreferenceKey(activeFile)
  const monacoLanguage = resolvedLanguage === 'notebook' ? 'json' : resolvedLanguage
  const reloadOpenCheckRunDetailsTab = appStoreActions.reloadOpenCheckRunDetailsTab
  const markdownDocuments = useMarkdownDocuments(activeFile, isMarkdown, mdViewMode, handleSave)
  const reviewFile = useMarkdownReviewFile(
    activeFile,
    isMarkdown && markdownAnnotationsEnabled && !isChangesMode && !customEditor
  )
  const getConflictNavigation = useEditorConflictNavigation()
  const activeConflictEntry =
    worktreeEntries.find((entry) => entry.path === activeFile.relativePath) ?? null
  const isCombinedDiff =
    activeFile.mode === 'diff' &&
    (activeFile.diffSource === 'combined-all' ||
      activeFile.diffSource === 'combined-uncommitted' ||
      activeFile.diffSource === 'combined-branch' ||
      activeFile.diffSource === 'combined-commit')

  if (activeFile.mode === 'git-graph') {
    return (
      <GitGraphTab
        key={activeFile.worktreeId}
        worktreeId={activeFile.worktreeId}
        tabId={viewStateScopeId}
      />
    )
  }

  if (activeFile.mode === 'pull-request') {
    return (
      <PullRequestTab
        key={activeFile.worktreeId}
        worktreeId={activeFile.worktreeId}
        isVisible={isVisible}
      />
    )
  }

  if (activeFile.mode === 'check-details') {
    const checkRunDetails = activeFile.checkRunDetails
    if (!checkRunDetails) {
      return (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
          {t('auto.components.editor.EditorContent.6c4f1a8d2e', 'Check details are unavailable.')}
        </div>
      )
    }
    const details = checkRunDetails.details
    return (
      <CheckRunDetailsPanel
        key={JSON.stringify([activeFile.id, viewStateScopeId, checkRunDetails.contextKey])}
        tabId={activeFile.id}
        viewStateScopeId={viewStateScopeId}
        contextKey={checkRunDetails.contextKey}
        check={checkRunDetails.check}
        details={details}
        loading={checkRunDetails.loading}
        error={checkRunDetails.error}
        openUrl={details?.detailsUrl ?? details?.url ?? checkRunDetails.check.url}
        worktreeId={activeFile.worktreeId}
        onRefresh={() => {
          void reloadOpenCheckRunDetailsTab(activeFile.id)
        }}
      />
    )
  }

  if (activeFile.mode === 'conflict-review') {
    return (
      <EditorConflictReviewSurface
        activeFile={activeFile}
        viewStateScopeId={viewStateScopeId}
        fileContents={fileContents}
        editBuffers={editBuffers}
        openFiles={openFiles}
        worktreeEntries={worktreeEntries}
        pendingEditorReveal={pendingEditorReveal}
        getConflictNavigation={getConflictNavigation}
        handleContentChangeForFile={handleContentChangeForFile}
        handleSaveForFile={handleSaveForFile}
        reloadContent={reloadContent}
      />
    )
  }

  if (isCombinedDiff) {
    return (
      <CombinedDiffViewer
        key={viewStateScopeId}
        file={activeFile}
        isVisible={isVisible}
        viewStateKey={diffViewStateKey}
        viewStateScopeId={viewStateScopeId}
      />
    )
  }

  if (activeFile.mode === 'markdown-preview') {
    const fileContent = fileContents[activeFile.id]
    if (!fileContent) {
      return (
        <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
          {t('auto.components.editor.EditorContent.37a0e81fa6', 'Loading preview...')}
        </div>
      )
    }
    if (fileContent.loadError) {
      return (
        <EditorFileLoadErrorView
          message={fileContent.loadError}
          code={fileContent.loadErrorCode}
          worktreeId={activeFile.worktreeId}
          onRetry={() => reloadContent(activeFile, USER_RETRY)}
          onHostStarted={() => reloadContent(activeFile, HOST_STARTED)}
        />
      )
    }
    if (fileContent.isBinary) {
      return (
        <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
          {t(
            'auto.components.editor.EditorContent.8608ce4cb1',
            'Markdown preview is unavailable for binary files.'
          )}
        </div>
      )
    }
    const { sourceFileId: previewSourceFileId, content: previewContent } = markdownPreviewContent(
      activeFile,
      editBuffers,
      fileContent.content
    )
    return (
      <div className="min-h-0 flex-1">
        <MarkdownPreviewSizeGate content={previewContent}>
          <MarkdownPreview
            key={`${viewStateScopeId}:${markdownPreviewViewStateKey}`}
            content={previewContent}
            filePath={activeFile.filePath}
            sourceFileId={previewSourceFileId}
            sourceWorktreeId={reviewFile?.worktreeId ?? activeFile.worktreeId}
            sourceRelativePath={reviewFile?.relativePath ?? activeFile.relativePath}
            sourceRuntimeEnvironmentId={activeFile.runtimeEnvironmentId}
            scrollCacheKey={markdownPreviewViewStateKey}
            initialAnchor={activeFile.markdownPreviewAnchor ?? null}
            showTableOfContents={showMarkdownTableOfContents}
            onCloseTableOfContents={onCloseMarkdownTableOfContents}
            markdownAnnotationsEnabled={reviewFile !== null}
            {...markdownDocuments.previewProps}
          />
        </MarkdownPreviewSizeGate>
      </div>
    )
  }

  if (activeFile.mode === 'edit') {
    return (
      <EditorEditFileSurface
        activeFile={activeFile}
        viewStateScopeId={viewStateScopeId}
        editorViewStateKey={editorViewStateKey}
        diffViewStateKey={diffViewStateKey}
        pdfViewStateKey={pdfViewStateKey}
        pdfPreferenceKey={pdfPreferenceKey}
        fileContent={fileContents[activeFile.id]}
        diffContent={diffContents[activeFile.id]}
        editBuffer={editBuffers[activeFile.id]}
        activeConflictEntry={activeConflictEntry}
        monacoLanguage={monacoLanguage}
        isMarkdown={isMarkdown}
        isMermaid={isMermaid}
        isSvg={isSvg}
        isCsv={isCsv}
        isNotebook={isNotebook}
        customEditor={customEditor}
        mdViewMode={mdViewMode}
        inlineMarkdownRenderState={inlineMarkdownRenderState}
        isChangesMode={isChangesMode}
        sideBySide={sideBySide}
        showMarkdownTableOfContents={showMarkdownTableOfContents}
        showMarkdownFrontmatter={showMarkdownFrontmatter}
        onCloseMarkdownTableOfContents={onCloseMarkdownTableOfContents}
        markdownReviewFile={reviewFile}
        pendingEditorReveal={pendingEditorReveal}
        markdownDocuments={markdownDocuments}
        getConflictNavigation={getConflictNavigation}
        getMarkdownSourceLineOffset={getMarkdownSourceLineOffset}
        handleContentChange={handleContentChange}
        handleDirtyStateHint={handleDirtyStateHint}
        handleSave={handleSave}
        reloadContent={reloadContent}
      />
    )
  }

  return (
    <EditorDiffFileSurface
      activeFile={activeFile}
      diffContent={diffContents[activeFile.id]}
      editBuffer={editBuffers[activeFile.id]}
      resolvedLanguage={monacoLanguage}
      sideBySide={sideBySide}
      viewStateScopeId={viewStateScopeId}
      diffViewStateKey={diffViewStateKey}
      mdViewMode={mdViewMode}
      isMarkdown={isMarkdown}
      showMarkdownTableOfContents={showMarkdownTableOfContents}
      onCloseMarkdownTableOfContents={onCloseMarkdownTableOfContents}
      markdownAnnotationsEnabled={markdownAnnotationsEnabled}
      markdownDocuments={markdownDocuments}
      onContentChange={handleContentChange}
      onSave={handleSave}
      reloadContent={reloadContent}
    />
  )
}
