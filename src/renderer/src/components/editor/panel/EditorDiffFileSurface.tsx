import { Collapse } from '@/components/ui/collapse'
import { DiffTooLargeNotice } from '../diff/large-files/DiffTooLargeNotice'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getDiffContentSignature } from '../diff/sections/diff-content-signature'
import { DiffViewer, ImageDiffViewer, MarkdownPreview } from '../editor-lazy-views'
import { ExternalFileChangeBanner } from '../external-changes/ExternalFileChangeBanner'
import { EditorFileLoadErrorView } from '../loading/EditorFileLoadErrorView'
import {
  HOST_STARTED,
  USER_RETRY,
  type DiffContent,
  type ReloadContentOptions
} from '../loading/editor-panel-content-types'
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
  diffContent: DiffContent | undefined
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
  reloadContent: (file: OpenFile, options?: ReloadContentOptions) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (!diffContent) {
    return (
      <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
        {t('auto.components.editor.EditorContent.c88c73a0d3', 'Loading diff...')}
      </div>
    )
  }

  // The failed diff's text is the error message, which an editable diff could save into the file.
  if (diffContent.loadError && editBuffer === undefined) {
    return (
      <EditorFileLoadErrorView
        message={diffContent.loadError}
        worktreeId={activeFile.worktreeId}
        onRetry={() => reloadContent(activeFile, USER_RETRY)}
        onHostStarted={() => reloadContent(activeFile, HOST_STARTED)}
      />
    )
  }

  const isEditable =
    activeFile.diffSource === 'unstaged' &&
    !(diffContent.kind === 'text' && diffContent.modifiedIsSymlink)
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
  const externalChangeBanner = (
    <Collapse open={activeFile.externalMutation === 'changed'}>
      <ExternalFileChangeBanner
        file={activeFile}
        currentContent={modifiedDiffContent}
        reloadContent={reloadContent}
        readOnly={!isEditable}
      />
    </Collapse>
  )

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
  const modifiedModelKey = `${diffViewStateKey}:modified:${getDiffContentSignature(diffContent.modifiedContent)}:${diffReloadNonce}`
  const diffViewer = (
    <DiffViewer
      // Refresh through modifiedModelKey; keying the widget by content would remount and flash on save.
      // DiffViewer wires edit tracking and save only at mount, so a file/symlink swap must remount it.
      key={`${viewStateScopeId}:${diffReloadNonce}:${isEditable}`}
      modelKey={diffViewStateKey}
      modelOwnerKey={activeFile.id}
      viewStateId={viewStateScopeId}
      originalModelKey={originalModelKey}
      modifiedModelKey={modifiedModelKey}
      originalContent={diffContent.originalContent}
      modifiedContent={modifiedDiffContent}
      savedContent={diffContent.modifiedContent}
      largeDiffRenderLimit={diffContent.largeDiffRenderLimit}
      largeDiffSaveContentAvailable={largeDiffSaveContentAvailable}
      language={resolvedLanguage}
      filePath={activeFile.filePath}
      relativePath={activeFile.relativePath}
      sideBySide={sideBySide}
      editable={isEditable}
      worktreeId={activeFile.worktreeId}
      noteSource={activeFile}
      onContentChange={isEditable ? onContentChange : undefined}
      onSave={isEditable ? (isMarkdown ? markdownDocuments.mdSave : onSave) : undefined}
      // A deleted file has no Modified text to blame.
      blameFileId={diffContent.modifiedContent === '' ? undefined : activeFile.id}
    />
  )
  return (
    // Keep a stable flex-column wrapper (h-full prevents zero-height collapse) so async banners never remount DiffViewer.
    <div className="flex h-full min-h-0 flex-col">
      {externalChangeBanner}
      <div className="flex min-h-0 flex-1 flex-col">{diffViewer}</div>
    </div>
  )
}
