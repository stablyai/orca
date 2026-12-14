import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatWindowLabel } from '../../status-bar/usage/rate-limit-window-localized-label'
import {
  getTightestUsageResetAt,
  getUsageHeadlineSection
} from '../../status-bar/usage/usage-headline-sections'
import { getUsageHealthTone } from '../../status-bar/usage/usage-health-tone'
import { formatUsagePercentageLabel } from '../../status-bar/usage/usage-percentage-label'
import { getUsageRosterRowState } from '../../status-bar/usage/usage-roster-row-state'
import {
  AccountUsageSummary,
  TONE_TEXT,
  useResetLabel,
  useUsageDisplay
} from './account-card-usage'

/** Names Claude and Codex usage windows once, above account rows whose cells skip their labels. */
export function AccountUsageColumns({
  readings
}: {
  readings: readonly (ProviderRateLimits | null)[]
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!readings.some((reading) => reading?.weekly || reading?.session)) {
    return null
  }
  return (
    <div aria-hidden="true" className="@container">
      <div className="flex justify-end gap-3 pr-24 pb-1 text-xs text-muted-foreground @max-[460px]:hidden">
        <span className="w-24">{t('auto.components.status.bar.tooltip.252c096536', 'Weekly')}</span>
        <span className="w-24">{formatWindowLabel(300)}</span>
      </div>
    </div>
  )
}

/** One calm line for a collapsed provider: the tightest window and when it resets. */
export function AccountUsageReadout({ limits }: { limits: ProviderRateLimits }): React.JSX.Element {
  const t = useTranslate()
  const display = useUsageDisplay()
  const headline = getUsageHeadlineSection(limits, t)
  const usable =
    headline && limits.status !== 'error' && Number.isFinite(headline.window.usedPercent)
  const reset = useResetLabel(usable ? getTightestUsageResetAt(limits, headline, t) : null)
  if (!usable) {
    return headline && limits.status === 'error' ? (
      <span className="truncate text-xs text-muted-foreground">
        {getUsageRosterRowState(limits, false, t)?.statusLabel}
      </span>
    ) : (
      <AccountUsageSummary limits={limits} />
    )
  }
  const { usedPercent } = headline.window
  return (
    <span className="truncate text-settings-detail tabular-nums">
      <span className={cn('font-medium', TONE_TEXT[getUsageHealthTone(usedPercent)])}>
        {formatUsagePercentageLabel(usedPercent, display, t)}
      </span>
      {reset && <span className="text-muted-foreground"> · {reset}</span>}
    </span>
  )
}
