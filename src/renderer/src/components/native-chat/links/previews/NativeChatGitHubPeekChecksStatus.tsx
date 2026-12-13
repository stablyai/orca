import { CircleCheck, CircleX, Clock } from 'lucide-react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { ProviderCheckSummary } from '../../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import {
  getCancelledCheckCount,
  getProviderChecksOutcome
} from '../../../../../../shared/source-control/checks/provider-check-summary'

type PeekChecksOutcome = 'success' | 'failure' | 'pending' | 'cancelled'

const PR_CHECKS_STYLE = {
  success: { Icon: CircleCheck, tone: 'text-emerald-600 dark:text-emerald-300' },
  failure: { Icon: CircleX, tone: 'text-rose-600 dark:text-rose-300' },
  pending: { Icon: Clock, tone: 'text-amber-600 dark:text-amber-300' },
  cancelled: { Icon: CircleX, tone: 'text-muted-foreground' }
} as const

function formatChecksLabel(
  outcome: PeekChecksOutcome,
  summary: ProviderCheckSummary | undefined,
  t: Translate
): string {
  switch (outcome) {
    case 'success':
      return summary && summary.passed > 0
        ? t(
            'components.native-chat.githubPeek.checksPassingCount',
            '{{passed}}/{{total}} passing',
            {
              passed: summary.passed,
              total: summary.total
            }
          )
        : t('browser.newTab.checks.passing', 'Checks passing')
    case 'failure': {
      const failed = summary ? summary.failed - (getCancelledCheckCount(summary) ?? 0) : 0
      return summary && failed > 0
        ? t(
            'components.native-chat.githubPeek.checksFailingCount',
            '{{failed}}/{{total}} failing',
            {
              failed,
              total: summary.total
            }
          )
        : t('browser.newTab.checks.failing', 'Checks failing')
    }
    case 'pending':
      return summary && summary.pending > 0
        ? t(
            'components.native-chat.githubPeek.checksPendingCount',
            '{{pending}}/{{total}} pending',
            { pending: summary.pending, total: summary.total }
          )
        : t('browser.newTab.checks.pending', 'Checks pending')
    case 'cancelled': {
      const canceled = summary ? (getCancelledCheckCount(summary) ?? summary.failed) : 0
      return summary && canceled > 0
        ? t(
            'components.native-chat.githubPeek.checksCanceledCount',
            '{{canceled}}/{{total}} canceled',
            {
              canceled,
              total: summary.total
            }
          )
        : t('browser.newTab.checks.canceled', 'Checks canceled')
    }
  }
}

export function NativeChatGitHubPeekChecksStatus({
  item
}: {
  item: GitHubWorkItem
}): React.JSX.Element | null {
  const t = useTranslate()
  if (item.type !== 'pr' || (item.state !== 'open' && item.state !== 'draft')) {
    return null
  }
  const outcome = getProviderChecksOutcome(item.checksSummary, item.checksStatus)
  if (
    outcome !== 'success' &&
    outcome !== 'failure' &&
    outcome !== 'pending' &&
    outcome !== 'cancelled'
  ) {
    return null
  }
  const summary =
    item.checksSummary &&
    item.checksSummary.total > 0 &&
    item.checksSummary.scope !== 'pipeline' &&
    (item.checksStatus === undefined || item.checksSummary.state === item.checksStatus)
      ? item.checksSummary
      : undefined
  const { Icon, tone } = PR_CHECKS_STYLE[outcome]
  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 text-2xs font-medium tabular-nums ${tone}`}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span>{formatChecksLabel(outcome, summary, t)}</span>
    </span>
  )
}
