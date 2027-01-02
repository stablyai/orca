import { Plus } from 'lucide-react'
import { formatMarkdownReviewCardQuote } from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import { DiffCommentPopover } from '../../../diff-comments/DiffCommentPopover'
import type { RichMarkdownAnnotationTarget } from './rich-markdown-review-annotations'
import { useTranslate } from '@/i18n/use-translate'

type RichMarkdownAnnotationOverlayProps = {
  target: RichMarkdownAnnotationTarget | null
  popover: RichMarkdownAnnotationTarget | null
  onBodyChange: (body: string) => void
  markdownSourceLineOffset: number
  onOpenPopover: () => void
  onCancelPopover: () => void
  onSubmit: (body: string) => Promise<void>
}

export function RichMarkdownAnnotationOverlay({
  target,
  popover,
  onBodyChange,
  markdownSourceLineOffset,
  onOpenPopover,
  onCancelPopover,
  onSubmit
}: RichMarkdownAnnotationOverlayProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {target ? (
        <button
          type="button"
          className="orca-diff-comment-add-btn rich-markdown-comment-add-btn"
          // Why: horizontal placement is CSS so it follows the current shell width and reading column.
          style={{ top: target.buttonTop ?? 56 }}
          title={t(
            'auto.components.editor.RichMarkdownAnnotationOverlay.6f2f3a6001',
            'Add review note'
          )}
          aria-label={t(
            'auto.components.editor.RichMarkdownAnnotationOverlay.6f2f3a6001',
            'Add review note'
          )}
          onMouseDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onOpenPopover()
          }}
        >
          <Plus className="size-3.5" strokeWidth={2.5} />
        </button>
      ) : null}
      {popover ? (
        <DiffCommentPopover
          key={`${popover.startLine ?? popover.lineNumber}:${popover.lineNumber}`}
          lineNumber={popover.lineNumber + markdownSourceLineOffset}
          startLine={
            popover.startLine === undefined
              ? undefined
              : popover.startLine + markdownSourceLineOffset
          }
          top={popover.top}
          title={t(
            'auto.components.editor.RichMarkdownAnnotationOverlay.069b5677b8',
            'Selected text'
          )}
          quote={formatMarkdownReviewCardQuote(popover.selectedText)}
          initialBody={popover.body}
          takesFocusBack={popover.inUse}
          onBodyChange={onBodyChange}
          onCancel={onCancelPopover}
          onSubmit={onSubmit}
        />
      ) : null}
    </>
  )
}
