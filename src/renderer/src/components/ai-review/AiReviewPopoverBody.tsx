import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AiReviewRange, AiReviewReviewer } from '#shared/ai-review/ai-review-types'
import type { AiReviewState } from './use-ai-review'
import { aiReviewRangeText, aiReviewRunStateLabel, aiReviewerStateLabel } from './ai-review-copy'

const FALLBACK_DEFAULTS = ['claude', 'codex']

function initialPicks(reviewers: AiReviewReviewer[], saved: string[] | undefined): string[] {
  const available = reviewers.filter((reviewer) => reviewer.available).map((r) => r.id)
  const preferred = (saved?.length ? saved : FALLBACK_DEFAULTS).filter((id) =>
    available.includes(id)
  )
  return preferred.length ? preferred : available.slice(0, 1)
}

export function AiReviewPopoverBody({
  review,
  branchBaseRef,
  preferBranch
}: {
  review: AiReviewState
  /** The diff viewer's compare base; branch review is offered only when there is one. */
  branchBaseRef: string | null
  preferBranch: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const savedDefaults = useAppStoreKey(
    'settings',
    (settings) => settings?.aiReview?.defaultReviewers
  )
  const [picked, setPicked] = useState<string[] | null>(null)
  const [rangeKind, setRangeKind] = useState<AiReviewRange['kind']>(
    preferBranch && branchBaseRef ? 'branch' : 'uncommitted'
  )
  const { reviewers, run, loadReviewers } = review
  useEffect(() => loadReviewers(), [loadReviewers])
  useEffect(() => {
    if (reviewers && picked === null) {
      setPicked(initialPicks(reviewers, savedDefaults))
    }
  }, [picked, reviewers, savedDefaults])

  const running = run?.state === 'running'
  // A reviewer that became unavailable (e.g. uninstalled) leaves the selection.
  const selection = (picked ?? []).filter((id) =>
    reviewers?.some((reviewer) => reviewer.id === id && reviewer.available)
  )
  const range: AiReviewRange =
    rangeKind === 'branch' && branchBaseRef
      ? { kind: 'branch', baseRef: branchBaseRef }
      : { kind: 'uncommitted' }
  const toggle = (id: string, on: boolean): void =>
    setPicked((current) =>
      on ? [...(current ?? []), id] : (current ?? []).filter((entry) => entry !== id)
    )

  return (
    <div className="flex flex-col gap-3 p-3 text-xs">
      <div className="font-medium text-foreground">
        {t('aiReview.popover.title', 'Review with AI')}
      </div>
      {running ? (
        // The running review's own range, which another client may have chosen; the pick waits for the next one.
        <div className="text-muted-foreground">{aiReviewRangeText(run.range, t)}</div>
      ) : (
        <RadioGroup
          value={rangeKind}
          onValueChange={(value) => setRangeKind(value === 'branch' ? 'branch' : 'uncommitted')}
        >
          <label className="flex items-center gap-2 text-xs">
            <RadioGroupItem value="uncommitted" />
            {t('aiReview.range.uncommitted', 'Uncommitted changes')}
          </label>
          <label className="flex items-center gap-2 text-xs">
            <RadioGroupItem value="branch" disabled={!branchBaseRef} />
            {branchBaseRef
              ? t('aiReview.range.branch', 'Branch vs {{baseRef}}', { baseRef: branchBaseRef })
              : t('aiReview.range.branchUnavailable', 'Branch (no compare base)')}
          </label>
        </RadioGroup>
      )}
      <div className="flex flex-col gap-1.5">
        <div className="text-muted-foreground">{t('aiReview.popover.reviewers', 'Reviewers')}</div>
        {reviewers === null ? (
          <LoadingSpinner className="size-3.5" />
        ) : (
          reviewers.map((reviewer) => (
            <label key={reviewer.id} className="flex items-start gap-2 text-xs">
              <Checkbox
                checked={selection.includes(reviewer.id)}
                disabled={!reviewer.available || running}
                onCheckedChange={(checked) => toggle(reviewer.id, checked === true)}
              />
              <span className="flex min-w-0 flex-col">
                <span>{reviewer.label}</span>
                {reviewer.unavailableReason ? (
                  <span className="text-muted-foreground">{reviewer.unavailableReason}</span>
                ) : null}
              </span>
            </label>
          ))
        )}
      </div>
      {run ? (
        <div className="flex flex-col gap-1 border-t border-border pt-2">
          <div className="text-muted-foreground">{aiReviewRunStateLabel(run.state, t)}</div>
          {run.reviewers.map((reviewer) => (
            <div key={reviewer.reviewerId} className="flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <span>{reviewer.label}</span>
                <span className="text-muted-foreground">
                  {reviewer.state === 'done'
                    ? t('aiReview.status.findings', 'Findings: {{total}}', {
                        total: reviewer.findingCount ?? 0
                      })
                    : aiReviewerStateLabel(reviewer.state, t)}
                </span>
              </div>
              {reviewer.error ? (
                <span className="break-words text-destructive">{reviewer.error}</span>
              ) : null}
              {reviewer.generalNote ? (
                <span className="text-muted-foreground">
                  {t(
                    'aiReview.status.generalNote',
                    'Its reply was not a findings list; kept as one general note.'
                  )}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {review.error ? <div className="break-words text-destructive">{review.error}</div> : null}
      <div className="flex justify-end gap-2">
        {running ? (
          <Button variant="ghost" size="xs" onClick={review.cancel}>
            {t('aiReview.action.cancel', 'Stop review')}
          </Button>
        ) : (
          <Button
            size="xs"
            disabled={selection.length === 0 || review.starting}
            onClick={() => void review.start(selection, range)}
          >
            {run ? t('aiReview.action.rerun', 'Run again') : t('aiReview.action.run', 'Run review')}
          </Button>
        )}
      </div>
    </div>
  )
}
