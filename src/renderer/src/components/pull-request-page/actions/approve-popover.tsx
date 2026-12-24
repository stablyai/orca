import React, { useState } from 'react'
import { Check, LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  getScreenSubmitModifierLabel,
  handleScreenFormSubmitKey
} from '@/lib/keyboard/screen-submit-shortcut'
import type { GitHubPRViewerReview } from '../../../../../shared/github/pull-requests/pr-review-submission'

/** Approve beside Merge. The popover is the confirm step, since an approval notifies people. */
export function PRApprovePopover({
  viewerReview,
  ready,
  pending,
  onApprove,
  className
}: {
  viewerReview: GitHubPRViewerReview | undefined
  /** False until the details name the head commit the approval attaches to. */
  ready: boolean
  pending: boolean
  onApprove: (body: string) => Promise<boolean>
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState('')
  const approveLabel = t('auto.components.PullRequestPage.reviewApprove', 'Approve')
  const approved = viewerReview?.approved === true
  const unavailableReason = viewerReview?.didAuthor
    ? t(
        'auto.components.PullRequestPage.approveOwnUnavailable',
        "GitHub doesn't let you approve your own pull request"
      )
    : approved
      ? t('auto.components.PullRequestPage.approvedByYou', 'You approved this pull request')
      : null

  if (unavailableReason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          {/* aria-disabled, not disabled: it keeps focus and hover, so its tooltip can say why. */}
          <Button
            type="button"
            variant="outline"
            size="toolbar"
            className={className}
            aria-disabled
          >
            <Check className="size-3.5" />
            {approved
              ? t('auto.components.PullRequestPage.approvedState', 'Approved')
              : approveLabel}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {unavailableReason}
        </TooltipContent>
      </Tooltip>
    )
  }

  const approve = async (): Promise<void> => {
    if (ready && !pending && (await onApprove(body))) {
      setBody('')
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="toolbar"
          className={className}
          disabled={!ready}
          aria-busy={pending}
        >
          {pending ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Check className="size-3.5" />
          )}
          {approveLabel}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <form
          className="flex flex-col gap-3 p-3"
          onKeyDown={handleScreenFormSubmitKey}
          onSubmit={(formEvent) => {
            formEvent.preventDefault()
            void approve()
          }}
        >
          {/* Why: locked while sending, so a success can't clear text typed after the review left. */}
          <Textarea
            disabled={pending}
            value={body}
            onChange={(changeEvent) => setBody(changeEvent.target.value)}
            placeholder={t(
              'auto.components.PullRequestPage.approveCommentPlaceholder',
              'Leave a comment (optional)'
            )}
            aria-label={t('auto.components.PullRequestPage.reviewSummary', 'Review summary')}
          />
          <Button type="submit" size="toolbar" className="self-end" disabled={!ready || pending}>
            {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('auto.components.PullRequestPage.approveSubmit', 'Approve pull request')}
            <ButtonKeyHint modifierLabel={getScreenSubmitModifierLabel()} />
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
