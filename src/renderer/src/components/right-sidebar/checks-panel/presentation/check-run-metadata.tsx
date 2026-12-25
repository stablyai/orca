import { getCheckStatusLabel } from '@/components/github/pr-check-presentation'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { PRCheckDetail } from '../../../../../../shared/github/checks/check-types'
import { formatCheckTimestamp } from './check-details-model'

export function CheckRunMetadata({
  check,
  startedAt: startedAtIso,
  completedAt: completedAtIso
}: {
  check: PRCheckDetail
  startedAt: string | null | undefined
  completedAt: string | null | undefined
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const startedAt = formatCheckTimestamp(startedAtIso, intlLocale)
  const completedAt = formatCheckTimestamp(completedAtIso, intlLocale)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
      <span>
        {t('auto.components.right.sidebar.checks.panel.content.a54ae21c6f', 'Status:')}{' '}
        {getCheckStatusLabel(check, t)}
      </span>
      {startedAt && (
        <span>
          {t('auto.components.right.sidebar.checks.panel.content.fd46a70f1a', 'Started')}{' '}
          {startedAt}
        </span>
      )}
      {completedAt && (
        <span>
          {t('auto.components.right.sidebar.checks.panel.content.00e1c1658a', 'Completed')}{' '}
          {completedAt}
        </span>
      )}
      {check.checkRunId && (
        <span className="font-mono">
          {t('auto.components.right.sidebar.checks.panel.content.aa8494ae3c', 'check #')}
          {check.checkRunId}
        </span>
      )}
      {check.workflowRunId && (
        <span className="font-mono">
          {t('auto.components.right.sidebar.checks.panel.content.2dd5ddabc4', 'workflow #')}
          {check.workflowRunId}
        </span>
      )}
    </div>
  )
}
