import { diffCommentOwnerKey } from '@/store/slices/diff-comments/diff-comment-owner'
import { cloneElement, isValidElement, useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { Check, Copy, Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import {
  formatMarkdownReviewCardQuote,
  formatSavedMarkdownReviewCardQuote,
  getMarkdownReviewCardQuote,
  getMarkdownReviewHighlightedText,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import {
  discardUnsentReviewText,
  isSendingReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { DiffCommentCard } from '../../../diff-comments/DiffCommentCard'
import {
  MarkdownPreviewAnnotationComposer,
  MarkdownPreviewSingleNoteSendMenu
} from './MarkdownPreviewAnnotationComposer'
import {
  getMarkdownPreviewAnnotationQuote,
  getMarkdownPreviewBlockRange,
  type MarkdownPreviewAnnotationQuote
} from './markdown-preview-block-model'
import { getMarkdownAnnotationSelectedText } from './markdown-preview-annotation-shortcut'
import type {
  MarkdownPreviewBlockRange,
  MarkdownPreviewPositionNode
} from '../render-tree/markdown-preview-types'
import type { MarkdownPreviewFoundation } from '../surface/use-markdown-preview-foundation'
import type { MarkdownPreviewReviewActions } from './use-markdown-preview-review-actions'

export function useMarkdownPreviewAnnotationRenderers({
  foundation,
  reviewActions,
  filePath,
  content,
  markdownAnnotationsEnabled
}: {
  foundation: MarkdownPreviewFoundation
  reviewActions: MarkdownPreviewReviewActions
  filePath: string
  content: string
  markdownAnnotationsEnabled: boolean
}) {
  const {
    commentOwner,
    sourceWorktree,
    sourceRelativePath,
    activeAnnotationBlockKey,
    activeAnnotationId,
    activeAnnotationText,
    lostAnnotationText,
    lostAnnotationQuote,
    annotationTakesFocusRef,
    annotationTextKey,
    openAnnotation,
    keepAnnotationQuote,
    closeAnnotation,
    activeReviewCommentId,
    attentionReviewCommentId,
    addDiffComment,
    clearDeliveredDiffComments,
    copiedReviewNoteId,
    deleteDiffComment,
    renderedContent,
    updateDiffComment
  } = foundation
  const {
    getMarkdownCommentsForRange,
    handleAnnotatedMarkdownBlockClick,
    handleCopyMarkdownReviewNote
  } = reviewActions

  const renderAnnotationControls = useCallback(
    (
      range: MarkdownPreviewBlockRange,
      blockKey: string,
      annotationQuote?: MarkdownPreviewAnnotationQuote
    ): React.ReactNode => {
      if (!commentOwner || !sourceWorktree || sourceRelativePath === null) {
        return null
      }
      if (!markdownAnnotationsEnabled) {
        return null
      }
      const commentsForBlock = getMarkdownCommentsForRange(range)
      const startLine = range.startLine === range.endLine ? undefined : range.startLine
      const activeSelectedText =
        activeAnnotationBlockKey === blockKey ? activeAnnotationText : undefined

      const getBlockText = (): string =>
        getMarkdownReviewHighlightedText(content, { startLine, lineNumber: range.endLine })
      const blockText =
        annotationQuote?.isCut && commentsForBlock.length > 0 ? getBlockText() : undefined
      const codeBlock =
        blockKey.startsWith('pre:') && commentsForBlock.length > 0
          ? content
              .split(/\r\n|\r|\n/)
              .slice(range.startLine - 1, range.endLine)
              .join('\n')
          : undefined
      const isLost = activeAnnotationBlockKey === blockKey && lostAnnotationText !== undefined
      const noteQuote = isLost ? lostAnnotationQuote : annotationQuote
      const getNoteText = (): string => (isLost ? lostAnnotationText : getBlockText())

      const handleSubmit = async (body: string): Promise<boolean> => {
        // A complete quote stays rendered text, which the rich editor needs to highlight the note.
        const completeQuote = noteQuote?.isCut ? undefined : noteQuote?.cardText
        const selectedText = activeSelectedText ?? completeQuote ?? getNoteText()
        const result = await addDiffComment(commentOwner, {
          worktreeId: sourceWorktree.id,
          filePath: sourceRelativePath,
          source: 'markdown',
          startLine,
          lineNumber: range.endLine,
          ...(selectedText ? { selectedText } : {}),
          body,
          side: 'modified'
        })
        if (result) {
          closeAnnotation(activeAnnotationId)
          return true
        }
        // The composer keeps the draft for retry.
        toast.error(
          translate('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment')
        )
        return false
      }

      return (
        // Mark transient review controls for both PDF scrubbing and export CSS because they render inside the document subtree.
        <div className="markdown-annotation-controls" data-orca-export-hide="true">
          <button
            type="button"
            className="markdown-annotation-add"
            aria-label={translate('auto.components.editor.MarkdownPreview.13f94d760c', 'Add note')}
            title={translate('auto.components.editor.MarkdownPreview.13f94d760c', 'Add note')}
            // Keep the text selection so the click below can quote it.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              const block = event.currentTarget.closest('[data-annotation-block-key]')
              const selectedText = block
                ? getMarkdownAnnotationSelectedText(block, window.getSelection())
                : undefined
              if (activeAnnotationBlockKey !== blockKey) {
                openAnnotation(blockKey, selectedText)
              } else if (!isSendingReviewText(annotationTextKey)) {
                discardUnsentReviewText(annotationTextKey)
                closeAnnotation(activeAnnotationId)
              }
            }}
          >
            <Plus className="size-3" />
          </button>
          {activeAnnotationBlockKey === blockKey ? (
            <MarkdownPreviewAnnotationComposer
              key={annotationTextKey}
              textKey={annotationTextKey}
              takesFocusRef={annotationTakesFocusRef}
              lineNumber={range.endLine}
              startLine={startLine}
              quote={
                formatMarkdownReviewCardQuote(activeSelectedText) ??
                noteQuote?.cardText ??
                formatMarkdownReviewCardQuote(getNoteText())
              }
              blockQuote={annotationQuote}
              onBlockQuoteShown={isLost ? undefined : keepAnnotationQuote}
              onCancel={() => closeAnnotation(activeAnnotationId)}
              onSubmit={handleSubmit}
            />
          ) : null}
          <div className="markdown-annotation-note-stack">
            {commentsForBlock.map((comment) => (
              <div
                key={`${diffCommentOwnerKey(commentOwner)}:${comment.id}`}
                data-markdown-review-note-id={comment.id}
                className={`markdown-annotation-card ${
                  activeReviewCommentId === comment.id ? 'is-active' : ''
                } ${attentionReviewCommentId === comment.id ? 'is-attention' : ''}`.trim()}
              >
                <DiffCommentCard
                  editKey={`${diffCommentOwnerKey(commentOwner)}:${comment.id}`}
                  lineNumber={comment.lineNumber}
                  startLine={comment.startLine}
                  label={null}
                  quote={
                    (comment.selectedText === blockText ? annotationQuote?.cardText : undefined) ??
                    formatSavedMarkdownReviewCardQuote(comment.selectedText, codeBlock) ??
                    annotationQuote?.cardText ??
                    getMarkdownReviewCardQuote(content, comment)
                  }
                  body={comment.body}
                  sentAt={comment.sentAt}
                  onDelete={() =>
                    void (commentOwner && deleteDiffComment(commentOwner, comment.id))
                  }
                  onSubmitEdit={(body) =>
                    commentOwner
                      ? updateDiffComment(commentOwner, comment.id, body)
                      : Promise.resolve(false)
                  }
                  headerActions={
                    <>
                      <button
                        type="button"
                        className="orca-diff-comment-pill-btn"
                        title={
                          copiedReviewNoteId === comment.id
                            ? translate(
                                'auto.components.editor.MarkdownPreview.94b520a96a',
                                'Copied note'
                              )
                            : translate(
                                'auto.components.editor.MarkdownPreview.f961e94057',
                                'Copy note for agent'
                              )
                        }
                        aria-label={
                          copiedReviewNoteId === comment.id
                            ? translate(
                                'auto.components.editor.MarkdownPreview.94b520a96a',
                                'Copied note'
                              )
                            : translate(
                                'auto.components.editor.MarkdownPreview.f961e94057',
                                'Copy note for agent'
                              )
                        }
                        onClick={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          void handleCopyMarkdownReviewNote(comment as MarkdownReviewNote)
                        }}
                      >
                        {copiedReviewNoteId === comment.id ? (
                          <Check className="size-3" />
                        ) : (
                          <Copy className="size-3" />
                        )}
                      </button>
                      <MarkdownPreviewSingleNoteSendMenu
                        owner={commentOwner}
                        worktreeId={sourceWorktree.id}
                        filePath={filePath}
                        content={renderedContent}
                        note={comment as MarkdownReviewNote}
                        modeSlot="preview-inline"
                        onDelivered={(notes) =>
                          void (commentOwner && clearDeliveredDiffComments(commentOwner, notes))
                        }
                      />
                    </>
                  }
                />
              </div>
            ))}
          </div>
        </div>
      )
    },
    [
      activeAnnotationBlockKey,
      activeAnnotationId,
      activeAnnotationText,
      lostAnnotationText,
      lostAnnotationQuote,
      activeReviewCommentId,
      attentionReviewCommentId,
      addDiffComment,
      annotationTakesFocusRef,
      annotationTextKey,
      closeAnnotation,
      keepAnnotationQuote,
      openAnnotation,
      clearDeliveredDiffComments,
      copiedReviewNoteId,
      deleteDiffComment,
      filePath,
      getMarkdownCommentsForRange,
      handleCopyMarkdownReviewNote,
      markdownAnnotationsEnabled,
      content,
      renderedContent,
      sourceRelativePath,
      commentOwner,
      sourceWorktree,
      updateDiffComment
    ]
  )

  const wrapAnnotatedBlock = useCallback(
    (
      tagName: string,
      node: MarkdownPreviewPositionNode | undefined,
      rendered: React.ReactNode
    ): React.ReactNode => {
      const range = getMarkdownPreviewBlockRange(node)
      if (!range) {
        return rendered
      }
      const blockKey = `${tagName}:${range.startLine}-${range.endLine}`
      const canRenderControls =
        Boolean(commentOwner && sourceWorktree && sourceRelativePath !== null) &&
        markdownAnnotationsEnabled
      const controls = canRenderControls
        ? renderAnnotationControls(range, blockKey, getMarkdownPreviewAnnotationQuote(rendered))
        : null
      if (!controls) {
        // Without review controls there is no wrapper, so the block itself names its source lines;
        // a component that doesn't forward them (a callout) falls back to path and text.
        return isValidElement<Record<string, unknown>>(rendered)
          ? cloneElement(rendered, {
              'data-source-line': range.startLine,
              'data-source-end-line': range.endLine
            })
          : rendered
      }
      return (
        <div
          className={cn(
            'markdown-annotation-block',
            getMarkdownCommentsForRange(range).length > 0 && 'has-review-notes',
            activeAnnotationBlockKey === blockKey && 'is-adding-note'
          )}
          data-source-line={range.startLine}
          data-source-end-line={range.endLine}
          data-annotation-block-key={blockKey}
          onClick={(event) => handleAnnotatedMarkdownBlockClick(range, event)}
        >
          {rendered}
          {controls}
        </div>
      )
    },
    [
      activeAnnotationBlockKey,
      commentOwner,
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick,
      markdownAnnotationsEnabled,
      renderAnnotationControls,
      sourceRelativePath,
      sourceWorktree
    ]
  )

  return useMemo(
    () => ({
      activeAnnotationBlockKey,
      renderAnnotationControls,
      wrapAnnotatedBlock,
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick
    }),
    [
      activeAnnotationBlockKey,
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick,
      renderAnnotationControls,
      wrapAnnotatedBlock
    ]
  )
}

export type MarkdownPreviewAnnotationRenderers = ReturnType<
  typeof useMarkdownPreviewAnnotationRenderers
>
