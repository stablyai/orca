import React from 'react'
import { CircleDashed, ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getCheckCountChips, type PRCheckCounts } from '@/components/github/pr-check-counts'
import {
  getCancelledCheckCount,
  getProviderChecksOutcome
} from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import { CHECK_COLOR, CHECK_ICON } from './check-presentation'

function summaryCounts(review: HostedReviewInfo): PRCheckCounts | null {
  const summary = review.checksSummary
  if (!summary || summary.total <= 0) {
    return null
  }
  const cancelled = getCancelledCheckCount(summary) ?? 0
  const needsAction = Math.min(summary.actionRequired ?? 0, summary.pending)
  return {
    passing: summary.passed,
    failing: Math.max(0, summary.failed - cancelled),
    cancelled,
    needsAction,
    pending: Math.max(0, summary.pending - needsAction),
    neutral: summary.neutral
  }
}

function checksHeadline(
  outcome: ReturnType<typeof getProviderChecksOutcome>,
  counts: PRCheckCounts | null,
  total: number,
  t: Translate
): string {
  if (counts && total > 0) {
    if (counts.failing > 0) {
      return t('auto.components.prCheckCounts.checksFailing', '{{count}} checks failing', {
        count: counts.failing,
        defaultValue_one: '{{count}} check failing'
      })
    }
    if (counts.needsAction > 0) {
      return t('auto.components.prCheckCounts.checksNeedAction', '{{count}} checks need action', {
        count: counts.needsAction,
        defaultValue_one: '{{count}} check needs action'
      })
    }
    if (counts.pending > 0) {
      return t('auto.components.prCheckCounts.checksPending', '{{count}} checks pending', {
        count: counts.pending,
        defaultValue_one: '{{count}} check pending'
      })
    }
    if (counts.cancelled > 0) {
      return t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    }
    if (counts.passing === total) {
      return t('auto.components.prCheckCounts.allChecksPassing', 'All checks passing')
    }
    return t(
      'auto.components.prCheckCounts.checksPassingOfTotal',
      '{{passing}} of {{count}} checks passing',
      {
        count: total,
        passing: counts.passing,
        defaultValue_one: '{{passing}} of {{count}} check passing'
      }
    )
  }
  switch (outcome) {
    case 'success':
      return t('auto.components.prCheckCounts.allChecksPassing', 'All checks passing')
    case 'failure':
      return t('checksPanel.summaryOnly.checksFailing', 'Checks failing')
    case 'cancelled':
      return t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    case 'pending':
      return t('checksPanel.summaryOnly.checksPending', 'Checks pending')
    case 'neutral':
      return t('checksPanel.summaryOnly.checksUnresolved', 'Checks unresolved')
    case 'none':
    case 'unknown':
    case undefined:
      return t('auto.components.GitHubItemDialog.e52bed9264', 'No checks reported yet')
  }
}

export function SummaryOnlyReviewActions({
  providerName,
  onOpenReview
}: {
  providerName: string
  onOpenReview: (event: React.MouseEvent<HTMLButtonElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button type="button" variant="outline" size="xs" onClick={onOpenReview}>
      <ExternalLink className="size-3.5" />
      {t('auto.components.right.sidebar.ChecksPanel.5c88c6db07', 'Open on {{value0}}', {
        value0: providerName
      })}
    </Button>
  )
}

export function SummaryOnlyHostedReviewChecks({
  review,
  providerName
}: {
  review: HostedReviewInfo
  providerName: string
}): React.JSX.Element {
  const t = useTranslate()
  const noReportedChecks = review.checksSummary
    ? review.checksSummary.total === 0
    : review.status === 'neutral'
  const outcome = noReportedChecks
    ? 'none'
    : getProviderChecksOutcome(review.checksSummary, review.status)
  const counts = summaryCounts(review)
  const chips = counts ? getCheckCountChips(counts, t) : []
  const headline = checksHeadline(outcome, counts, review.checksSummary?.total ?? 0, t)
  const Icon = outcome === 'none' ? CircleDashed : (CHECK_ICON[outcome] ?? CircleDashed)

  return (
    <div className="space-y-2 border-b border-border px-3 py-3">
      <div className="flex items-center gap-2">
        {outcome === 'pending' ? (
          <SpinnerFrame>
            <Icon className={cn('block size-3.5 shrink-0', CHECK_COLOR.pending)} />
          </SpinnerFrame>
        ) : (
          <Icon
            className={cn(
              'size-3.5 shrink-0',
              outcome === 'none'
                ? 'text-muted-foreground'
                : (CHECK_COLOR[outcome] ?? 'text-muted-foreground')
            )}
          />
        )}
        <span className="text-xs font-medium text-foreground">{headline}</span>
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-2xs">
          {chips.map((chip) => (
            <span key={chip.tone} className={cn(CHECK_COLOR[chip.tone] ?? 'text-muted-foreground')}>
              {chip.label}
            </span>
          ))}
        </div>
      )}
      <p className="text-2xs text-muted-foreground">
        {t(
          'checksPanel.summaryOnly.viewOnProvider',
          'Detailed checks and comments are available on {{provider}}.',
          { provider: providerName }
        )}
      </p>
    </div>
  )
}
