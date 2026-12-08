import React from 'react'
import { ChevronDown, ChevronRight, Trash2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { removePendingReviewComment, type PendingReviewComment } from './pending-review-store'

function PendingCommentCard({
  comment,
  onRemove,
  disabled
}: {
  comment: PendingReviewComment
  onRemove: () => void
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const lineLabel =
    comment.startLine !== undefined && comment.startLine !== comment.line
      ? t('auto.components.PullRequestPage.reviewCommentLines', 'Lines {{value0}}–{{value1}}', {
          value0: comment.startLine,
          value1: comment.line
        })
      : t('auto.components.PullRequestPage.reviewCommentLine', 'Line {{value0}}', {
          value0: comment.line
        })
  const removeLabel = t('auto.components.PullRequestPage.removePendingComment', 'Remove comment')
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <div className="flex min-w-0 items-center gap-2 border-b border-border bg-muted/40 py-1 pr-1 pl-3">
        <span className="min-w-0 truncate font-mono text-xs text-foreground" title={comment.path}>
          {comment.path}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{lineLabel}</span>
        <span className="min-w-0 flex-1" />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={removeLabel}
              disabled={disabled}
              onClick={onRemove}
            >
              <Trash2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {removeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      {comment.snippet ? (
        <div className="overflow-x-auto border-b border-border bg-muted/20 py-1 font-mono text-xs leading-5 scrollbar-sleek">
          {comment.snippet.lines.map((text, index) => (
            <div key={index} className="flex min-w-max">
              <span className="w-12 shrink-0 pr-3 text-right text-muted-foreground select-none">
                {comment.snippet!.startLine + index}
              </span>
              <span className="pr-3 whitespace-pre text-foreground">{text || ' '}</span>
            </div>
          ))}
        </div>
      ) : null}
      <p className="px-3 py-2 text-[13px] break-words whitespace-pre-wrap text-foreground">
        {comment.body}
      </p>
    </div>
  )
}

/** GitHub-style list of the review's pending line comments, foldable under its heading. */
export function PendingCommentsList({
  reviewKey,
  comments,
  disabled
}: {
  reviewKey: string
  comments: readonly PendingReviewComment[]
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = React.useState(true)
  if (comments.length === 0) {
    return null
  }
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger variant="row">
        <span className="flex items-center gap-2 px-1">
          <Chevron className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-semibold">
            {t('auto.components.PullRequestPage.pendingCommentsHeading', 'Pending comments')}
          </span>
          <Badge variant="secondary">{comments.length}</Badge>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 flex flex-col gap-2">
          {comments.map((comment) => (
            <PendingCommentCard
              key={comment.id}
              comment={comment}
              disabled={disabled}
              onRemove={() => removePendingReviewComment(reviewKey, comment.id)}
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}
