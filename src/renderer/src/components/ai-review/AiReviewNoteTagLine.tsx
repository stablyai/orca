import type { AiReviewNoteTag } from '../../../../shared/ai-review/ai-review-types'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { aiReviewSeverityClassName, aiReviewSeverityLabel } from './ai-review-copy'

/** Who flagged a review finding, how severe it is, and its one-line title, above the note body. */
export function AiReviewNoteTagLine({ tag }: { tag: AiReviewNoteTag }): React.JSX.Element {
  const t = useTranslate()
  const others = (tag.also ?? []).map((entry) => entry.reviewerLabel)
  return (
    <div className="flex min-w-0 flex-col gap-0.5" data-testid="ai-review-note-tag">
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
        <span className={cn('font-medium', aiReviewSeverityClassName(tag.severity))}>
          {aiReviewSeverityLabel(tag.severity, t)}
        </span>
        <span className="text-muted-foreground">
          {others.length
            ? t('aiReview.tag.reviewersWithOthers', '{{reviewer}}, also {{others}}', {
                reviewer: tag.reviewerLabel,
                others: others.join(', ')
              })
            : tag.reviewerLabel}
        </span>
      </div>
      <div className="text-xs font-medium text-foreground">{tag.title}</div>
    </div>
  )
}
