import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { getProviderChecksOutcome } from '../../../../../../shared/source-control/checks/provider-check-summary'

type PeekChecksOutcome = 'success' | 'failure' | 'pending' | 'cancelled'

const PR_CHECKS_DOT_TONE: Record<PeekChecksOutcome, string> = {
  success: 'bg-emerald-500 dark:bg-emerald-400',
  failure: 'bg-rose-500 dark:bg-rose-400',
  pending: 'bg-amber-500 dark:bg-amber-400',
  cancelled: 'bg-muted-foreground'
}

function getChecksStatusLabel(outcome: PeekChecksOutcome, t: Translate): string {
  switch (outcome) {
    case 'success':
      return t('browser.newTab.checks.passing', 'Checks passing')
    case 'failure':
      return t('browser.newTab.checks.failing', 'Checks failing')
    case 'pending':
      return t('browser.newTab.checks.pending', 'Checks pending')
    case 'cancelled':
      return t('browser.newTab.checks.canceled', 'Checks canceled')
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
  const compactText = summary ? `${summary.passed}/${summary.total}` : 'CI'
  const statusLabel = getChecksStatusLabel(outcome, t)
  const accessibleLabel = summary ? `${statusLabel} (${compactText})` : statusLabel
  return (
    <span
      role="img"
      title={accessibleLabel}
      aria-label={accessibleLabel}
      className="inline-flex max-w-full items-center gap-1.5 text-2xs font-medium text-muted-foreground tabular-nums"
    >
      <span
        className={`inline-block size-2 shrink-0 rounded-full ${PR_CHECKS_DOT_TONE[outcome]}`}
        aria-hidden
      />
      <span aria-hidden>{compactText}</span>
    </span>
  )
}
