import React, { useId, useState } from 'react'
import { LoaderCircle, MessageSquareText, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import {
  getScreenSubmitModifierLabel,
  isScreenSubmitShortcut
} from '@/lib/keyboard/screen-submit-shortcut'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { submitPRReviewForRepo } from '@/components/github/github-pr-review-submit'
import {
  GITHUB_PR_REVIEW_EVENTS,
  getPRReviewSubmitProblem,
  type GitHubPRReviewEvent
} from '../../../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import {
  clearPendingReview,
  completePendingReview,
  getPendingReview,
  restorePendingReview,
  setPendingReviewSummary,
  usePendingReview
} from './pending-review-store'
import { PendingCommentsList } from './pending-comments-list'

function ReviewEventChoice(props: {
  value: GitHubPRReviewEvent
  title: string
  note: string
  disabled?: boolean
}): React.JSX.Element {
  const id = useId()
  return (
    <div className={cn('flex items-start gap-2', props.disabled && 'opacity-50')}>
      <RadioGroupItem id={id} value={props.value} className="mt-0.5" disabled={props.disabled} />
      <div className="flex min-w-0 flex-col gap-0.5">
        <Label htmlFor={id}>{props.title}</Label>
        <p className="text-xs text-muted-foreground">{props.note}</p>
      </div>
    </div>
  )
}

function successMessage(event: GitHubPRReviewEvent): string {
  if (event === 'APPROVE') {
    return translate('auto.components.PullRequestPage.reviewApproved', 'Pull request approved.')
  }
  if (event === 'REQUEST_CHANGES') {
    return translate('auto.components.PullRequestPage.reviewChangesRequested', 'Changes requested.')
  }
  return translate('auto.components.PullRequestPage.reviewSubmitted', 'Review submitted.')
}

// Why: module scope, so a popover remounted mid-submit cannot send the same pending comments again.
const reviewKeysInFlight = new Set<string>()

/** Sends the pending review and reports the outcome; true once GitHub accepted it. */
async function submitPendingReview(args: {
  reviewKey: string
  event: GitHubPRReviewEvent
  request: Pick<
    Parameters<typeof submitPRReviewForRepo>[0],
    'repoPath' | 'repoId' | 'sourceContext' | 'prNumber' | 'prRepo'
  >
  headSha: string
}): Promise<boolean> {
  if (reviewKeysInFlight.has(args.reviewKey)) {
    return false
  }
  reviewKeysInFlight.add(args.reviewKey)
  try {
    return await sendPendingReview(args)
  } finally {
    reviewKeysInFlight.delete(args.reviewKey)
  }
}

async function sendPendingReview(
  args: Parameters<typeof submitPendingReview>[0]
): Promise<boolean> {
  const snapshot = getPendingReview(args.reviewKey)
  const failedText = translate(
    'auto.components.PullRequestPage.reviewSubmitFailed',
    'Failed to submit review.'
  )
  try {
    const result = await submitPRReviewForRepo({
      ...args.request,
      commitId: args.headSha,
      event: args.event,
      body: snapshot.summary,
      comments: snapshot.comments.map(({ path, line, startLine, body }) => ({
        path,
        line,
        ...(startLine !== undefined ? { startLine } : {}),
        body
      }))
    })
    if (!result.ok) {
      toast.error(codeHostErrorText(result) || failedText)
      return false
    }
    completePendingReview(args.reviewKey, snapshot)
    toast.success(
      result.includedGitHubDrafts
        ? translate(
            'auto.components.PullRequestPage.reviewSubmittedWithGitHubDrafts',
            'Review submitted, including comments you had pending on GitHub.'
          )
        : successMessage(args.event)
    )
    return true
  } catch (error) {
    toast.error(error instanceof Error ? error.message : failedText)
    return false
  }
}

export function SubmitReviewPopover({
  reviewKey,
  isDraft,
  viewerIsAuthor,
  headSha,
  repoPath,
  repoId,
  sourceContext,
  prNumber,
  prRepo,
  onSubmitted
}: {
  reviewKey: string
  isDraft: boolean
  /** GitHub refuses Approve and Request changes from the PR's own author. */
  viewerIsAuthor: boolean
  headSha: string | undefined
  repoPath: string
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  prNumber: number
  prRepo?: GitHubOwnerRepo | null
  onSubmitted: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const mountedRef = useMountedRef()
  const [open, setOpen] = useState(false)
  const [event, setEvent] = useState<GitHubPRReviewEvent>('COMMENT')
  const [submitting, setSubmitting] = useState(false)
  const pending = usePendingReview(reviewKey)
  const pendingCount = pending.comments.length
  const reviewCommitId = pending.commitId ?? headSha
  const reviewOnOlderCommit = Boolean(
    pendingCount > 0 && pending.commitId && headSha && pending.commitId !== headSha
  )
  // Why: GitHub refuses Approve and Request changes on drafts and from the PR's author.
  const verdictBlocked = isDraft || viewerIsAuthor
  const effectiveEvent: GitHubPRReviewEvent = verdictBlocked ? 'COMMENT' : event
  const problem = getPRReviewSubmitProblem({
    event: effectiveEvent,
    body: pending.summary,
    commentCount: pendingCount
  })
  const reviewLabel = t('auto.components.PullRequestPage.review', 'Review')

  const handleSubmit = async (): Promise<void> => {
    if (reviewKeysInFlight.has(reviewKey) || problem) {
      return
    }
    if (!reviewCommitId) {
      toast.error(
        t(
          'auto.components.PullRequestPage.reviewMissingHeadSha',
          'Unable to submit a review without the PR head SHA.'
        )
      )
      return
    }
    setSubmitting(true)
    const submitted = await submitPendingReview({
      reviewKey,
      event: effectiveEvent,
      request: { repoPath, repoId: repoId ?? undefined, sourceContext, prNumber, prRepo },
      headSha: reviewCommitId
    })
    if (!mountedRef.current) {
      return
    }
    setSubmitting(false)
    if (submitted) {
      onSubmitted()
      setOpen(false)
      setEvent('COMMENT')
    }
  }

  const problemHint =
    problem === 'bodyRequired'
      ? t(
          'auto.components.PullRequestPage.reviewBodyRequired',
          'Explain what needs to change before requesting changes.'
        )
      : problem === 'emptyReview'
        ? t(
            'auto.components.PullRequestPage.reviewEmpty',
            'Add a summary or a line comment to submit a comment review.'
          )
        : problem === 'tooManyComments'
          ? t(
              'auto.components.PullRequestPage.reviewTooManyComments',
              'This review has too many pending comments to submit at once.'
            )
          : null

  return (
    <Popover open={open} onOpenChange={(next) => !submitting && setOpen(next)}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="toolbar" aria-label={reviewLabel}>
          <MessageSquareText className="size-3.5" />
          <span className="@max-lg:hidden">{reviewLabel}</span>
          {pendingCount > 0 ? (
            <span className="rounded-full bg-muted px-1.5 text-2xs font-medium tabular-nums text-foreground">
              {pendingCount}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" wheelScroll className="w-[520px] max-w-[calc(100vw-32px)]">
        <div className="flex h-11 items-center gap-2 border-b border-border pr-2 pl-4">
          <span className="min-w-0 flex-1 text-sm font-semibold text-foreground">
            {t('auto.components.PullRequestPage.finishReview', 'Finish your review')}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t('auto.components.PullRequestPage.closeReview', 'Close')}
            disabled={submitting}
            onClick={() => setOpen(false)}
          >
            <X />
          </Button>
        </div>
        <div className="flex max-h-[min(70vh,600px)] flex-col gap-4 overflow-y-auto p-4 scrollbar-sleek">
          <Textarea
            autoFocus
            rows={4}
            className="max-h-60 min-h-20 resize-y"
            placeholder={t(
              'auto.components.PullRequestPage.reviewSummaryPlaceholder',
              'Leave a comment'
            )}
            value={pending.summary}
            disabled={submitting}
            onChange={(e) => setPendingReviewSummary(reviewKey, e.target.value)}
            onKeyDown={(e) => {
              if (isScreenSubmitShortcut(e)) {
                e.preventDefault()
                void handleSubmit()
              }
            }}
          />
          <RadioGroup
            value={effectiveEvent}
            onValueChange={(value) => {
              const next = GITHUB_PR_REVIEW_EVENTS.find((candidate) => candidate === value)
              if (next) {
                setEvent(next)
              }
            }}
            disabled={submitting}
          >
            <ReviewEventChoice
              value="COMMENT"
              title={t('auto.components.PullRequestPage.reviewEventComment', 'Comment')}
              note={t(
                'auto.components.PullRequestPage.reviewEventCommentNote',
                'Submit general feedback without explicit approval.'
              )}
            />
            <ReviewEventChoice
              value="APPROVE"
              disabled={verdictBlocked}
              title={t('auto.components.PullRequestPage.reviewEventApprove', 'Approve')}
              note={
                viewerIsAuthor
                  ? t(
                      'auto.components.PullRequestPage.reviewApproveOwnNote',
                      "Pull request authors can't approve their own pull requests."
                    )
                  : isDraft
                    ? t(
                        'auto.components.PullRequestPage.reviewApproveDraftNote',
                        "Draft pull requests can't be approved."
                      )
                    : t(
                        'auto.components.PullRequestPage.reviewEventApproveNote',
                        'Give your approval to merge these changes.'
                      )
              }
            />
            <ReviewEventChoice
              value="REQUEST_CHANGES"
              disabled={verdictBlocked}
              title={t(
                'auto.components.PullRequestPage.reviewEventRequestChanges',
                'Request changes'
              )}
              note={
                viewerIsAuthor
                  ? t(
                      'auto.components.PullRequestPage.reviewRequestChangesOwnNote',
                      "Pull request authors can't request changes on their own pull requests."
                    )
                  : isDraft
                    ? t(
                        'auto.components.PullRequestPage.reviewRequestChangesDraftNote',
                        "Changes can't be requested on draft pull requests."
                      )
                    : t(
                        'auto.components.PullRequestPage.reviewEventRequestChangesNote',
                        'Submit feedback that must be addressed before merging.'
                      )
              }
            />
          </RadioGroup>
          {reviewOnOlderCommit ? (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.PullRequestPage.reviewOnOlderCommit',
                'New commits were pushed after you started this review. It is submitted on the commit you reviewed, so its comments may show as outdated.'
              )}
            </p>
          ) : null}
          <PendingCommentsList
            reviewKey={reviewKey}
            comments={pending.comments}
            disabled={submitting}
          />
          {problemHint ? <p className="text-xs text-muted-foreground">{problemHint}</p> : null}
        </div>
        <div className="flex items-center gap-2 border-t border-border px-4 py-3">
          {pendingCount > 0 || pending.summary ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={() => {
                const discarded = getPendingReview(reviewKey)
                clearPendingReview(reviewKey)
                toast(t('auto.components.PullRequestPage.reviewDiscarded', 'Review discarded.'), {
                  action: {
                    label: t('auto.components.PullRequestPage.undoDiscardReview', 'Undo'),
                    onClick: () => restorePendingReview(reviewKey, discarded)
                  }
                })
              }}
            >
              {t('auto.components.PullRequestPage.discardPendingReview', 'Discard review')}
            </Button>
          ) : null}
          <span className="min-w-0 flex-1" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={submitting}
            onClick={() => setOpen(false)}
          >
            {t('auto.components.PullRequestPage.cancelReview', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={submitting || problem !== null}
            onClick={() => void handleSubmit()}
          >
            {submitting ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
            {t('auto.components.PullRequestPage.submitReview', 'Submit review')}
            <ShortcutKeyCombo
              keys={[getScreenSubmitModifierLabel(), 'Enter']}
              size="compact"
              onFill
            />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
