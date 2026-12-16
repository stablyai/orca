import type React from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  GEMINI_APP_FRESH_MS,
  GEMINI_APP_USAGE_PAGE,
  geminiAppExpired,
  type GeminiAppUsage
} from '../../../../../shared/agent-usage/gemini-app-usage'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatResetDuration } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { formatBareUsagePercentage, formatUsagePercentageLabel } from './usage-percentage-label'
import { useResetCountdownClock } from './useResetCountdownClock'

const PRODUCT_NAME = 'Gemini App'

type Props = { usage: GeminiAppUsage; display: UsagePercentageDisplay }

function useReading(usage: GeminiAppUsage): { now: number; status: string } {
  const t = useTranslate()
  const now = useResetCountdownClock(
    usage.status === 'ok'
      ? [
          (usage.updatedAt ?? usage.fetchedAt) + GEMINI_APP_FRESH_MS,
          usage.current.resetsAt,
          usage.weekly.resetsAt
        ]
      : []
  )
  const messages = {
    loading: t('geminiAppUsage.loading', 'Checking usage…'),
    notReady: t('geminiAppUsage.notReady', 'Open the default Orca browser profile and refresh.'),
    unavailable: t('geminiAppUsage.unavailable', 'Unavailable. Try refreshing.'),
    timeout: t('geminiAppUsage.timeout', 'Timed out. Try refreshing.'),
    signIn: t(
      'geminiAppUsage.signIn',
      'Sign in to Gemini in the default Orca browser and refresh.'
    ),
    unsupported: t(
      'geminiAppUsage.unsupported',
      'Cannot read this page. Check the English usage page.'
    ),
    ok: geminiAppExpired(usage, now) ? t('geminiAppUsage.stale', 'Out of date') : ''
  }
  return { now, status: messages[usage.status] }
}

export function GeminiAppChip({
  usage,
  display,
  compact
}: Props & { compact: boolean }): React.JSX.Element {
  const t = useTranslate()
  const { status } = useReading(usage)
  const summary =
    usage.status === 'ok' && !status
      ? formatUsagePercentageLabel(usage.current.usedPercent, display, t)
      : '—'
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={status || summary}>
      <AgentIcon agent="gemini" size={14} />
      {PRODUCT_NAME}{' '}
      {compact && usage.status === 'ok' && !status
        ? formatBareUsagePercentage(usage.current.usedPercent, display, t)
        : summary}
    </span>
  )
}

export function GeminiAppUsageRow({ usage, display }: Props): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { now, status } = useReading(usage)
  const date = (time: number | null) =>
    time === null ? t('geminiAppUsage.unknown', 'Unknown') : new Date(time).toLocaleString(locale)
  return (
    <section aria-label={PRODUCT_NAME} className="space-y-1 border-b px-2 py-2 text-xs">
      <div className="flex items-center gap-1 font-medium">
        <AgentIcon agent="gemini" size={14} />
        {PRODUCT_NAME} {usage.status === 'ok' ? usage.plan : null}
      </div>
      <div role="status">{status}</div>
      {usage.status === 'ok' && (
        <>
          {(['current', 'weekly'] as const).map((key) => {
            const { usedPercent, resetsAt } = usage[key]
            return (
              <div key={key} className="tabular-nums">
                <div className="flex justify-between">
                  {key === 'current'
                    ? t('geminiAppUsage.current', 'Current window')
                    : t('geminiAppUsage.weekly', 'Weekly limit')}
                  <span>{formatUsagePercentageLabel(usedPercent, display, t)}</span>
                </div>
                <div className="text-muted-foreground">
                  {t('geminiAppUsage.reset', 'Resets')} · {date(resetsAt)}
                  {resetsAt !== null &&
                    resetsAt > now &&
                    ` · ${formatResetDuration(resetsAt - now)}`}
                </div>
              </div>
            )
          })}
          <div className="text-muted-foreground">
            {t('geminiAppUsage.updated', 'Source update (estimated)')} · {date(usage.updatedAt)}
            <br />
            {t('geminiAppUsage.fetched', 'Last read')} · {date(usage.fetchedAt)}
          </div>
        </>
      )}
      <div className="break-words text-muted-foreground">
        {t(
          'geminiAppUsage.source',
          'Default Orca browser profile. The Mac app account may differ.'
        )}
        <br />
        {GEMINI_APP_USAGE_PAGE}
      </div>
    </section>
  )
}
