import { diffCommentOwnerKey } from '@/store/slices/diff-comments/diff-comment-owner'
import { Children, cloneElement, isValidElement, useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import { Check, Copy, Plus } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'
import {
  formatMarkdownReviewCardQuote,
  getMarkdownReviewCardQuote,
  getMarkdownReviewHighlightedText,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import { DiffCommentCard } from '../../../diff-comments/DiffCommentCard'
import {
  MarkdownPreviewAnnotationComposer,
  MarkdownPreviewSingleNoteSendMenu
} from './MarkdownPreviewAnnotationComposer'
import {
  getMarkdownPreviewAnnotationQuote,
  getMarkdownPreviewBlockRange,
  getMarkdownPreviewTableBodyRowRanges,
  isMarkdownPreviewTableBodyRow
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
    setActiveAnnotationBlockKey,
    annotationSelection,
    setAnnotationSelection,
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

  const renderAnnotationParts = useCallback(
    (
      range: MarkdownPreviewBlockRange,
      blockKey: string,
      annotationQuote?: string
    ): { addButton: React.ReactNode; thread: React.ReactNode; hasThread: boolean } | null => {
      if (!commentOwner || !sourceWorktree || sourceRelativePath === null) {
        return null
      }
      if (!markdownAnnotationsEnabled) {
        return null
      }
      const commentsForBlock = getMarkdownCommentsForRange(range)
      const startLine = range.startLine === range.endLine ? undefined : range.startLine
      const activeSelectedText =
        annotationSelection?.blockKey === blockKey ? annotationSelection.selectedText : undefined

      const handleSubmit = async (body: string): Promise<boolean> => {
        const selectedText =
          activeSelectedText ??
          annotationQuote ??
          getMarkdownReviewHighlightedText(content, { startLine, lineNumber: range.endLine })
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
          setActiveAnnotationBlockKey((current) => (current === blockKey ? null : current))
          return true
        }
        // The composer keeps the draft for retry.
        toast.error(
          translate('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment')
        )
        return false
      }

      const isComposerOpen = activeAnnotationBlockKey === blockKey
      return {
        hasThread: isComposerOpen || commentsForBlock.length > 0,
        addButton: (
          <button
            type="button"
            className="markdown-annotation-add"
            data-orca-export-hide="true"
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
              setAnnotationSelection(selectedText ? { blockKey, selectedText } : null)
              setActiveAnnotationBlockKey((current) => (current === blockKey ? null : blockKey))
            }}
          >
            <Plus className="size-3" />
          </button>
        ),
        thread: (
          <>
            {isComposerOpen ? (
              <MarkdownPreviewAnnotationComposer
                key={diffCommentOwnerKey(commentOwner)}
                lineNumber={range.endLine}
                startLine={startLine}
                quote={
                  formatMarkdownReviewCardQuote(activeSelectedText) ??
                  annotationQuote ??
                  getMarkdownReviewCardQuote(content, { startLine, lineNumber: range.endLine })
                }
                onCancel={() => setActiveAnnotationBlockKey(null)}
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
                    lineNumber={comment.lineNumber}
                    startLine={comment.startLine}
                    label={null}
                    quote={
                      formatMarkdownReviewCardQuote(comment.selectedText) ??
                      annotationQuote ??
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
          </>
        )
      }
    },
    [
      activeAnnotationBlockKey,
      activeReviewCommentId,
      attentionReviewCommentId,
      addDiffComment,
      annotationSelection,
      setAnnotationSelection,
      clearDeliveredDiffComments,
      copiedReviewNoteId,
      deleteDiffComment,
      filePath,
      getMarkdownCommentsForRange,
      handleCopyMarkdownReviewNote,
      markdownAnnotationsEnabled,
      content,
      renderedContent,
      setActiveAnnotationBlockKey,
      sourceRelativePath,
      commentOwner,
      sourceWorktree,
      updateDiffComment
    ]
  )

  const renderAnnotationControls = useCallback(
    (
      range: MarkdownPreviewBlockRange,
      blockKey: string,
      annotationQuote?: string
    ): React.ReactNode => {
      const parts = renderAnnotationParts(range, blockKey, annotationQuote)
      return parts ? (
        // Mark transient review controls for both PDF scrubbing and export CSS because they render inside the document subtree.
        <div className="markdown-annotation-controls" data-orca-export-hide="true">
          {parts.addButton}
          {parts.thread}
        </div>
      ) : null
    },
    [renderAnnotationParts]
  )

  const wrapAnnotatedBlock = useCallback(
    (
      tagName: string,
      node: MarkdownPreviewPositionNode | undefined,
      rendered: React.ReactNode
    ): React.ReactNode => {
      const blockRange = getMarkdownPreviewBlockRange(node)
      if (!blockRange) {
        return rendered
      }
      const range =
        tagName === 'table'
          ? { ...blockRange, nestedRanges: getMarkdownPreviewTableBodyRowRanges(node) }
          : blockRange
      const blockKey = `${tagName}:${range.startLine}-${range.endLine}`
      const controls = renderAnnotationControls(
        range,
        blockKey,
        getMarkdownPreviewAnnotationQuote(rendered)
      )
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
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick,
      renderAnnotationControls
    ]
  )

  const renderAnnotatedTableRow = useCallback(
    (
      node: MarkdownPreviewPositionNode | undefined,
      props: React.ComponentProps<'tr'>,
      children: React.ReactNode
    ): React.ReactNode => {
      const rowRange = isMarkdownPreviewTableBodyRow(node)
        ? getMarkdownPreviewBlockRange(node)
        : null
      if (!rowRange) {
        return <tr {...props}>{children}</tr>
      }
      const range = { ...rowRange, containedNotesOnly: true }
      const blockKey = `tr:${range.startLine}-${range.endLine}`
      const parts = renderAnnotationParts(
        range,
        blockKey,
        getMarkdownPreviewAnnotationQuote(children)
      )
      if (!parts) {
        return (
          <tr {...props} data-source-line={range.startLine} data-source-end-line={range.endLine}>
            {children}
          </tr>
        )
      }
      const cells = Children.toArray(children)
      const lastCellIndex = cells.findLastIndex((cell) => isValidElement(cell))
      const hasReviewNotes = getMarkdownCommentsForRange(range).length > 0
      return (
        <>
          <tr
            {...props}
            className={[
              props.className,
              'markdown-annotation-row',
              hasReviewNotes ? 'has-review-notes' : ''
            ]
              .filter(Boolean)
              .join(' ')}
            data-source-line={range.startLine}
            data-source-end-line={range.endLine}
            data-annotation-block-key={blockKey}
            onClick={(event) => handleAnnotatedMarkdownBlockClick(range, event)}
          >
            {cells.map((cell, index) =>
              index === lastCellIndex && isValidElement<{ children?: React.ReactNode }>(cell)
                ? cloneElement(cell, undefined, cell.props.children, parts.addButton)
                : cell
            )}
          </tr>
          {parts.hasThread ? (
            <tr className="markdown-annotation-row-notes" data-orca-export-hide="true">
              <td colSpan={cells.filter((cell) => isValidElement(cell)).length}>
                <div className="markdown-annotation-row-thread">{parts.thread}</div>
              </td>
            </tr>
          ) : null}
        </>
      )
    },
    [getMarkdownCommentsForRange, handleAnnotatedMarkdownBlockClick, renderAnnotationParts]
  )

  return useMemo(
    () => ({
      activeAnnotationBlockKey,
      renderAnnotationControls,
      renderAnnotatedTableRow,
      wrapAnnotatedBlock,
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick
    }),
    [
      activeAnnotationBlockKey,
      getMarkdownCommentsForRange,
      handleAnnotatedMarkdownBlockClick,
      renderAnnotationControls,
      renderAnnotatedTableRow,
      wrapAnnotatedBlock
    ]
  )
}

export type MarkdownPreviewAnnotationRenderers = ReturnType<
  typeof useMarkdownPreviewAnnotationRenderers
>
