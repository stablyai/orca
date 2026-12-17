import { useCallback, useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { MarkdownViewMode, OpenFile } from '@/store/slices/editor/types/open-file'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import { RICH_MARKDOWN_MAX_SIZE_BYTES } from '../../../../../shared/editor/markdown/rich-markdown-size-limit'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { MarkdownPreview, RichMarkdownEditor } from '../editor-lazy-views'
import { extractFrontMatter } from '../../../../../shared/markdown/markdown-front-matter'
import {
  byteOrderMarkRichEditing,
  frontMatterRichEditing,
  markdownFrontMatterInner
} from '../markdown/source-scanning/markdown-frontmatter'
import { exceedsMarkdownRenderOverrideSizeLimit } from '../markdown/render-mode/markdown-rich-size-limit'
import type { MarkdownRenderState } from '../markdown/render-mode/markdown-render-mode'
import { EditorMarkdownSplitSurface } from './EditorMarkdownSplitSurface'
import { RichMarkdownErrorBoundary } from '../rich-markdown/instance/RichMarkdownErrorBoundary'
import { usePendingMarkdownAnchor } from '../markdown/navigation/usePendingMarkdownAnchor'
import type { useMarkdownDocuments } from '../markdown/documents/useMarkdownDocuments'
import { appStoreActions } from '@/store/actions'

type MarkdownDocumentsController = ReturnType<typeof useMarkdownDocuments>

export function EditorMarkdownFileSurface({
  activeFile,
  viewStateScopeId,
  editorViewStateKey,
  currentContent,
  mdViewMode,
  inlineMarkdownRenderState,
  showMarkdownTableOfContents,
  showMarkdownFrontmatter,
  onCloseMarkdownTableOfContents,
  markdownAnnotationsEnabled,
  markdownDocuments,
  getMarkdownSourceLineOffset,
  handleContentChange,
  handleDirtyStateHint,
  monacoEditor
}: {
  activeFile: OpenFile
  viewStateScopeId: string
  editorViewStateKey: string
  currentContent: string
  mdViewMode: MarkdownViewMode
  inlineMarkdownRenderState: MarkdownRenderState | null
  showMarkdownTableOfContents: boolean
  showMarkdownFrontmatter: boolean
  onCloseMarkdownTableOfContents: () => void
  markdownAnnotationsEnabled: boolean
  markdownDocuments: MarkdownDocumentsController
  getMarkdownSourceLineOffset: (frontMatterRaw: string) => number
  handleContentChange: (content: string) => void
  handleDirtyStateHint: (dirty: boolean) => void
  monacoEditor: React.JSX.Element
}): React.JSX.Element {
  const t = useTranslate()
  const setSizeOverride = appStoreActions.setMarkdownRichModeSizeOverride
  const pendingAnchor = usePendingMarkdownAnchor(
    activeFile.id,
    viewStateScopeId,
    activeFile.worktreeId
  )
  const consumePendingMarkdownAnchor = appStoreActions.consumePendingMarkdownAnchor
  const settlePendingAnchor = useCallback(() => {
    if (pendingAnchor) {
      consumePendingMarkdownAnchor(pendingAnchor)
    }
  }, [consumePendingMarkdownAnchor, pendingAnchor])
  const renderedMode = inlineMarkdownRenderState?.renderMode
  const revealsAnchor = renderedMode === 'rich-editor' || renderedMode === 'preview'
  useEffect(() => {
    // Why: Monaco cannot reveal a heading; drop the anchor so it cannot jump a later rich render.
    if (!revealsAnchor) {
      settlePendingAnchor()
    }
  }, [revealsAnchor, settlePendingAnchor])

  if (activeFile.conflict?.conflictStatus === 'unresolved') {
    return <div className="h-full min-h-0">{monacoEditor}</div>
  }
  if (!inlineMarkdownRenderState) {
    return <div className="h-full min-h-0">{monacoEditor}</div>
  }
  const { renderMode, richModeUnsupportedMessage } = inlineMarkdownRenderState
  if (renderMode === 'source' && mdViewMode === 'rich') {
    // Only size fallbacks allow override; unsupported syntax cannot safely round-trip.
    const isSizeFallback = richModeUnsupportedMessage === null
    const canOverrideSize =
      isSizeFallback && !exceedsMarkdownRenderOverrideSizeLimit(currentContent)
    const richFallbackMessage =
      richModeUnsupportedMessage ??
      t(
        'editor.richMarkdown.tooLarge',
        'File is larger than the {{limit}} rich editing limit. Showing source mode instead.',
        { limit: formatBytes(RICH_MARKDOWN_MAX_SIZE_BYTES) }
      )
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex items-center gap-3 border-b border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1">{richFallbackMessage}</span>
          {canOverrideSize ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="shrink-0"
              onClick={() => setSizeOverride(activeFile.id, true)}
            >
              {t('editor.richMarkdown.openAnyway', 'Open anyway')}
            </Button>
          ) : null}
        </div>
        <div className="min-h-0 flex-1 h-full">{monacoEditor}</div>
      </div>
    )
  }
  if (renderMode === 'rich-editor') {
    const frontMatter = extractFrontMatter(currentContent)
    // Front matter keeps the BOM in its raw block; otherwise the BOM is split off the same way.
    const richEditing = frontMatter
      ? frontMatterRichEditing(frontMatter)
      : byteOrderMarkRichEditing(currentContent)
    const editorContent = richEditing ? richEditing.body : currentContent
    const onContentChange = richEditing
      ? (body: string): void => handleContentChange(richEditing.join(body))
      : handleContentChange
    const onSave = richEditing
      ? (body: string): Promise<boolean> => markdownDocuments.mdSave(richEditing.join(body))
      : markdownDocuments.mdSave

    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
          {/* Remount per pane and contain TipTap render failures to this editor. */}
          <RichMarkdownErrorBoundary key={viewStateScopeId} fileId={activeFile.id}>
            <RichMarkdownEditor
              fileId={activeFile.id}
              viewStateId={viewStateScopeId}
              content={editorContent}
              filePath={activeFile.filePath}
              worktreeId={activeFile.worktreeId}
              externalSshTargetId={activeFile.externalSshTargetId}
              runtimeEnvironmentId={activeFile.runtimeEnvironmentId}
              operationProvenance={activeFile.operationProvenance}
              scrollCacheKey={`${editorViewStateKey}:rich`}
              onContentChange={onContentChange}
              onDirtyStateHint={handleDirtyStateHint}
              onSave={onSave}
              onOpenDocLink={markdownDocuments.onOpenDocLink}
              markdownDocuments={markdownDocuments.markdownDocuments}
              showTableOfContents={showMarkdownTableOfContents}
              onCloseTableOfContents={onCloseMarkdownTableOfContents}
              markdownAnnotationsEnabled={markdownAnnotationsEnabled}
              markdownAnnotationFilePath={activeFile.relativePath}
              markdownSourceLineOffset={
                frontMatter ? getMarkdownSourceLineOffset(frontMatter.raw) : 0
              }
              markdownReviewContent={currentContent}
              pendingAnchor={pendingAnchor}
              onPendingAnchorSettled={settlePendingAnchor}
              // Place frontmatter below the toolbar to keep formatting controls at the top.
              headerSlot={
                <Collapse
                  open={Boolean(frontMatter && showMarkdownFrontmatter)}
                  className="shrink-0"
                >
                  {frontMatter ? (
                    <FrontMatterBanner inner={markdownFrontMatterInner(frontMatter)} />
                  ) : null}
                </Collapse>
              }
            />
          </RichMarkdownErrorBoundary>
        </div>
      </div>
    )
  }
  if (renderMode === 'split') {
    return (
      <EditorMarkdownSplitSurface
        monacoEditor={monacoEditor}
        preview={
          <MarkdownPreview
            key={`${viewStateScopeId}:${editorViewStateKey}:split`}
            content={currentContent}
            filePath={activeFile.filePath}
            sourceFileId={activeFile.id}
            sourceWorktreeId={activeFile.worktreeId}
            sourceRelativePath={activeFile.relativePath}
            sourceRuntimeEnvironmentId={activeFile.runtimeEnvironmentId}
            scrollCacheKey={`${editorViewStateKey}:split-preview`}
            showTableOfContents={showMarkdownTableOfContents}
            onCloseTableOfContents={onCloseMarkdownTableOfContents}
            markdownAnnotationsEnabled={markdownAnnotationsEnabled}
            {...markdownDocuments.previewProps}
          />
        }
      />
    )
  }
  if (renderMode === 'preview') {
    const shouldExplainRichFallback = mdViewMode === 'rich' && richModeUnsupportedMessage
    return (
      <div className="flex h-full min-h-0 flex-col">
        {shouldExplainRichFallback ? (
          <div className="border-b border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {richModeUnsupportedMessage}
          </div>
        ) : null}
        {/* Use preview when TipTap cannot safely own the document. */}
        <div className="min-h-0 flex-1">
          <MarkdownPreview
            key={`${viewStateScopeId}:${editorViewStateKey}`}
            content={currentContent}
            filePath={activeFile.filePath}
            sourceFileId={activeFile.id}
            sourceWorktreeId={activeFile.worktreeId}
            sourceRelativePath={activeFile.relativePath}
            sourceRuntimeEnvironmentId={activeFile.runtimeEnvironmentId}
            scrollCacheKey={`${editorViewStateKey}:preview`}
            initialAnchor={pendingAnchor?.anchor ?? null}
            onInitialAnchorSettled={settlePendingAnchor}
            showTableOfContents={showMarkdownTableOfContents}
            onCloseTableOfContents={onCloseMarkdownTableOfContents}
            markdownAnnotationsEnabled={markdownAnnotationsEnabled}
            {...markdownDocuments.previewProps}
          />
        </div>
      </div>
    )
  }
  return <div className="h-full min-h-0">{monacoEditor}</div>
}

function FrontMatterBanner({ inner }: { inner: string }): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="border-b border-border/60 bg-muted/40 px-3 py-2">
      <div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {t('auto.components.editor.EditorContent.e4b074749d', 'Front Matter')}
        <span className="ml-2 font-normal normal-case tracking-normal opacity-70">
          {t('auto.components.editor.EditorContent.56dba34e1a', '(edit in source mode)')}
        </span>
      </div>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground font-mono scrollbar-editor">
        {inner}
      </pre>
    </div>
  )
}
