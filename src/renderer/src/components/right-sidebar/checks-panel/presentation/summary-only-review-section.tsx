import React from 'react'
import { CircleDashed } from 'lucide-react'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  localizedHostedReviewCopy,
  resolveSupportedHostedReviewCopyProvider
} from '@/i18n/hosted-review-localized-copy'
import {
  countsFromSummary,
  getCheckCountChips,
  getCheckCountsHeadline
} from '@/components/github/pr-check-counts'
import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { CheckStatus } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { CHECK_COLOR, CHECK_ICON } from './check-presentation'

function outcomeHeadline(outcome: CheckStatus | 'cancelled' | 'none', t: Translate): string {
  switch (outcome) {
    case 'success':
      return t('auto.components.prCheckCounts.allChecksPassing', 'All checks passing')
    case 'failure':
      return t(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.checksFailing',
        'Checks failing'
      )
    case 'cancelled':
      return t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
    case 'pending':
      return t(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.checksPending',
        'Checks pending'
      )
    case 'neutral':
      return t(
        'auto.components.rightSidebar.parentPrChecks.rowSummary.noCheckSignal',
        'No check signal'
      )
    case 'none':
      return t('auto.components.GitHubItemDialog.e52bed9264', 'No checks reported yet')
  }
}

export function SummaryOnlyHostedReviewChecks({
  review
}: {
  review: HostedReviewInfo
}): React.JSX.Element {
  const t = useTranslate()
  const summary = review.checksSummary
  const outcome = summary?.total === 0 ? 'none' : getProviderChecksOutcome(summary, review.status)
  const counts = summary && summary.total > 0 ? countsFromSummary(summary) : null
  const chips = counts ? getCheckCountChips(counts, t) : []
  const headline =
    counts && summary
      ? getCheckCountsHeadline(counts, summary.total, t)
      : outcomeHeadline(outcome, t)
  const Icon = CHECK_ICON[outcome] ?? CircleDashed
  const { providerName } = localizedHostedReviewCopy(
    resolveSupportedHostedReviewCopyProvider(review.provider),
    t
  )

  return (
    <div className="space-y-2 border-b border-border px-3 py-3">
      <div className="flex items-center gap-2">
        {outcome === 'pending' ? (
          <SpinnerFrame>
            <Icon className={cn('block size-3.5 shrink-0', CHECK_COLOR.pending)} />
          </SpinnerFrame>
        ) : (
          <Icon
            className={cn('size-3.5 shrink-0', CHECK_COLOR[outcome] ?? 'text-muted-foreground')}
          />
        )}
        <span className="text-xs font-medium text-foreground">{headline}</span>
      </div>
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-2xs">
          {chips.map((chip) => (
            <span key={chip.tone} className={CHECK_COLOR[chip.tone]}>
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
