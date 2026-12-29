import React, { useId } from 'react'
import { ExternalLink, LoaderCircle, MessageSquareText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useReviewPopover } from './use-review-popover'
import { useUnsentGitHubText } from '@/components/github/use-unsent-github-text'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  getScreenSubmitModifierLabel,
  handleScreenFormSubmitKey
} from '@/lib/keyboard/screen-submit-shortcut'
import {
  GITHUB_PR_REVIEW_EVENTS,
  canSubmitPRVerdict,
  prReviewNeedsBody,
  type GitHubPRReviewEvent,
  type GitHubPRViewerReview
} from '../../../../../shared/github/pull-requests/pr-review-submission'

function isReviewEvent(value: string): value is GitHubPRReviewEvent {
  return GITHUB_PR_REVIEW_EVENTS.some((event) => event === value)
}

/** GitHub's "Review changes" box: a summary and one verdict, sent as a single review. */
export function PRSubmitReviewPopover({
  pending: reviewPending,
  verdictReady,
  headSha,
  viewerReview,
  reviewUrl,
  onSubmit
}: {
  pending: boolean
  verdictReady: boolean
  headSha: string | undefined
  viewerReview?: GitHubPRViewerReview
  /** The PR's Files page on GitHub, for line-by-line review Orca doesn't send yet. */
  reviewUrl: string
  onSubmit: (event: GitHubPRReviewEvent, body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { open, setOpen, checkHead } = useReviewPopover(headSha)
  const { body, setBody, verdict: event, setVerdict, sending, send } = useUnsentGitHubText('review')
  const pending = reviewPending || sending
  const bodyMissing = prReviewNeedsBody(event) && !body.trim()
  const canSelect = (option: GitHubPRReviewEvent) =>
    option === 'COMMENT' || (verdictReady && canSubmitPRVerdict(option, viewerReview))
  const verdictRefused = !canSelect(event)
  const triggerLabel = t('auto.components.PullRequestPage.reviewSubmitAction', 'Submit a review')

  const options: Record<GitHubPRReviewEvent, { title: string; note: string }> = {
    COMMENT: {
      title: t('auto.components.PullRequestPage.reviewComment', 'Comment'),
      note: t(
        'auto.components.PullRequestPage.reviewCommentNote',
        'Leave feedback without approving.'
      )
    },
    APPROVE: {
      title: t('auto.components.PullRequestPage.reviewApprove', 'Approve'),
      note: t('auto.components.PullRequestPage.reviewApproveNote', 'These changes can merge.')
    },
    REQUEST_CHANGES: {
      title: t('auto.components.PullRequestPage.reviewRequestChanges', 'Request changes'),
      note: t(
        'auto.components.PullRequestPage.reviewRequestChangesNote',
        'Feedback that must be addressed before merging.'
      )
    }
  }

  const submit = async (): Promise<void> => {
    if (bodyMissing || verdictRefused || pending || (event !== 'COMMENT' && !checkHead())) {
      return
    }
    if (await send(() => onSubmit(event, body))) {
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="toolbar" aria-label={triggerLabel}>
              {pending ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <MessageSquareText className="size-3.5" />
              )}
              <span className="@max-lg:hidden">
                {t('auto.components.PullRequestPage.review', 'Review')}
              </span>
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {triggerLabel}
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-80">
        <form
          className="flex flex-col gap-3 p-3"
          onKeyDown={handleScreenFormSubmitKey}
          onSubmit={(formEvent) => {
            formEvent.preventDefault()
            void submit()
          }}
        >
          {/* Why: locked while sending, so a success can't clear text typed after the review left. */}
          <Textarea
            disabled={pending}
            value={body}
            onChange={(changeEvent) => setBody(changeEvent.target.value)}
            placeholder={t('auto.components.PullRequestPage.reviewPlaceholder', 'Leave a comment')}
            aria-label={t('auto.components.PullRequestPage.reviewSummary', 'Review summary')}
            className="min-h-24"
          />
          <RadioGroup
            disabled={pending}
            value={event}
            onValueChange={(value) => {
              if (isReviewEvent(value)) {
                setVerdict(value)
              }
            }}
          >
            {GITHUB_PR_REVIEW_EVENTS.map((option) => (
              <div key={option} className="flex items-start gap-2">
                <RadioGroupItem
                  id={`${id}-${option}`}
                  value={option}
                  className="mt-0.5"
                  disabled={!canSelect(option)}
                />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <Label htmlFor={`${id}-${option}`}>{options[option].title}</Label>
                  <p className="text-xs text-muted-foreground">
                    {canSubmitPRVerdict(option, viewerReview)
                      ? options[option].note
                      : t(
                          'auto.components.PullRequestPage.reviewOwnVerdictUnavailable',
                          'Not available on your own pull request.'
                        )}
                  </p>
                </div>
              </div>
            ))}
          </RadioGroup>
          <div className="flex items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              onClick={(clickEvent) =>
                openAppHttpLink(reviewUrl, { event: clickEvent, destination: 'system' })
              }
            >
              <ExternalLink className="size-3.5" />
              {t('auto.components.PullRequestPage.reviewOnGitHub', 'Review on GitHub')}
            </Button>
            <Button
              type="submit"
              size="toolbar"
              disabled={bodyMissing || verdictRefused || pending}
            >
              {pending ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
              {t('auto.components.PullRequestPage.reviewSubmit', 'Submit review')}
              <ButtonKeyHint modifierLabel={getScreenSubmitModifierLabel()} />
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
