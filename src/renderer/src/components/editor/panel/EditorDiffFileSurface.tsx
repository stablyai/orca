import { DiffTooLargeNotice } from '../diff/large-files/DiffTooLargeNotice'
import { useTranslate } from '@/i18n/use-translate'
import { useStackCommitEditability } from '../stack-commit-edit/use-stack-commit-editability'
import { stackCommitReadOnlyMessage } from '../stack-commit-edit/stack-commit-read-only-message'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitDiffResult } from '../../../../../shared/git/diff/git-diff-compare-types'
import { getDiffContentSignature } from '../diff/sections/diff-content-signature'
import { DiffViewer, ImageDiffViewer, MarkdownPreview } from '../editor-lazy-views'
import { ExternalFileChangeBanner } from '../external-changes/ExternalFileChangeBanner'
import { MarkdownPreviewSizeGate } from '../markdown-preview/render-tree/MarkdownPreviewSizeGate'
import type { useMarkdownDocuments } from '../markdown/documents/useMarkdownDocuments'

type MarkdownDocumentsController = ReturnType<typeof useMarkdownDocuments>

export function EditorDiffFileSurface({
  activeFile,
  diffContent,
  editBuffer,
  resolvedLanguage,
  sideBySide,
  viewStateScopeId,
  diffViewStateKey,
  mdViewMode,
  isMarkdown,
  showMarkdownTableOfContents,
  onCloseMarkdownTableOfContents,
  markdownAnnotationsEnabled,
  markdownDocuments,
  onContentChange,
  onSave,
  reloadContent
}: {
  activeFile: OpenFile
  diffContent: GitDiffResult | undefined
  editBuffer: string | undefined
  resolvedLanguage: string
  sideBySide: boolean
  viewStateScopeId: string
  diffViewStateKey: string
  mdViewMode: 'source' | 'preview' | 'rich'
  isMarkdown: boolean
  showMarkdownTableOfContents: boolean
  onCloseMarkdownTableOfContents: () => void
  markdownAnnotationsEnabled: boolean
  markdownDocuments: MarkdownDocumentsController
  onContentChange: (content: string) => void
  onSave: (content: string) => Promise<boolean>
  reloadContent: (file: OpenFile) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isCommitDiff = activeFile.diffSource === 'commit'
  const commitEditability = useStackCommitEditability(
    isCommitDiff ? activeFile : null,
    isCommitDiff ? activeFile.relativePath : null
  )
  if (!diffContent) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
        {t('auto.components.editor.EditorContent.c88c73a0d3', 'Loading diff...')}
      </div>
    )
  }

  // Commit diffs edit the commit's blob; a limited render has no complete text to store back.
  const isEditable =
    activeFile.diffSource === 'unstaged' ||
    (isCommitDiff &&
      commitEditability.editable &&
      diffContent.kind === 'text' &&
      diffContent.largeDiffRenderLimit?.limited !== true)
  if (diffContent.kind === 'binary') {
    if (diffContent.tooLarge) {
      return <DiffTooLargeNotice forConnection={diffContent.tooLargeForConnection} />
    }
    if (diffContent.isImage) {
      return (
        <ImageDiffViewer
          originalContent={diffContent.originalContent}
          modifiedContent={diffContent.modifiedContent}
          filePath={activeFile.relativePath}
          mimeType={diffContent.mimeType}
          sideBySide={sideBySide}
        />
      )
    }
    return (
      <div className="flex h-full items-center justify-center px-6 text-center">
        <div className="space-y-2">
          <div className="text-sm font-medium text-foreground">
            {t('auto.components.editor.EditorContent.78541e254e', 'Binary file changed')}
          </div>
          <div className="text-xs text-muted-foreground">
            {activeFile.diffSource === 'branch'
              ? t(
                  'auto.components.editor.EditorContent.3c6e71df22',
                  'Text diff is unavailable for this file in branch compare.'
                )
              : t(
                  'auto.components.editor.EditorContent.8a0898ae4c',
                  'Text diff is unavailable for this file.'
                )}
          </div>
        </div>
      </div>
    )
  }

  const modifiedDiffContent = editBuffer ?? diffContent.modifiedContent
  const largeDiffSaveContentAvailable = !(
    diffContent.largeDiffRenderLimit?.limited === true &&
    editBuffer === undefined &&
    diffContent.modifiedContent.length === 0
  )
  const externalChangeBanner =
    activeFile.externalMutation === 'changed' ? (
      <ExternalFileChangeBanner
        file={activeFile}
        currentContent={modifiedDiffContent}
        reloadContent={reloadContent}
      />
    ) : null

  if (
    isMarkdown &&
    mdViewMode === 'preview' &&
    diffContent.largeDiffRenderLimit?.limited !== true
  ) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {externalChangeBanner}
        <div className="border-b border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {/* Markdown previews show the modified side because they cannot represent both additions and deletions. */}
          {t(
            'auto.components.editor.EditorContent.9640d1d3db',
            'Previewing the modified version of this diff. Switch to source mode to inspect changes.'
          )}
        </div>
        <div className="min-h-0 flex-1">
          <MarkdownPreviewSizeGate content={modifiedDiffContent} isDiff>
            <MarkdownPreview
              key={`${viewStateScopeId}:${diffViewStateKey}`}
              content={modifiedDiffContent}
              filePath={activeFile.filePath}
              sourceFileId={activeFile.id}
              sourceWorktreeId={activeFile.worktreeId}
              sourceRelativePath={activeFile.relativePath}
              sourceRuntimeEnvironmentId={activeFile.runtimeEnvironmentId}
              scrollCacheKey={`${diffViewStateKey}:preview`}
              showTableOfContents={showMarkdownTableOfContents}
              onCloseTableOfContents={onCloseMarkdownTableOfContents}
              markdownAnnotationsEnabled={markdownAnnotationsEnabled}
              {...markdownDocuments.previewProps}
            />
          </MarkdownPreviewSizeGate>
        </div>
      </div>
    )
  }

  const diffReloadNonce = activeFile.diffContentReloadNonce ?? 0
  const originalModelKey = `${diffViewStateKey}:original:${getDiffContentSignature(diffContent.originalContent)}`
  // A saved commit edit rewrites the commit; keeping its model lets undo continue into the next save.
  const modifiedModelKey = isCommitDiff
    ? `${diffViewStateKey}:modified:commit:${diffReloadNonce}`
    : `${diffViewStateKey}:modified:${getDiffContentSignature(diffContent.modifiedContent)}:${diffReloadNonce}`
  const diffViewer = (
    <DiffViewer
      // Refresh through modifiedModelKey; keying the widget by content would remount and flash on save.
      // Editability gates the save shortcut installed at mount, so it remounts when that answer lands.
      key={`${viewStateScopeId}:${diffReloadNonce}:${isEditable ? 'edit' : 'read'}`}
      modelKey={diffViewStateKey}
      modelOwnerKey={activeFile.id}
      originalModelKey={originalModelKey}
      modifiedModelKey={modifiedModelKey}
      originalContent={diffContent.originalContent}
      modifiedContent={modifiedDiffContent}
      largeDiffRenderLimit={diffContent.largeDiffRenderLimit}
      largeDiffSaveContentAvailable={largeDiffSaveContentAvailable}
      language={resolvedLanguage}
      filePath={activeFile.filePath}
      relativePath={activeFile.relativePath}
      sideBySide={sideBySide}
      editable={isEditable}
      readOnlyMessage={isCommitDiff ? stackCommitReadOnlyMessage(commitEditability) : undefined}
      worktreeId={activeFile.worktreeId}
      noteSource={activeFile}
      onContentChange={isEditable ? onContentChange : undefined}
      onSave={isEditable ? (isMarkdown ? markdownDocuments.mdSave : onSave) : undefined}
    />
  )
  if (activeFile.externalMutation !== 'changed') {
    return diffViewer
  }
  return (
    // The parent is not flex; h-full prevents zero-height collapse.
    <div className="flex h-full min-h-0 flex-col">
      {externalChangeBanner}
      <div className="flex min-h-0 flex-1 flex-col">{diffViewer}</div>
    </div>
  )
}
