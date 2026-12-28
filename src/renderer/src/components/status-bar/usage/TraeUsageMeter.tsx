import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { TRAE_USAGE_LABEL, type TraeUsage } from '#shared/agent-usage/trae-usage'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useTranslate } from '@/i18n/use-translate'
import { UsageBar, UsageValue } from './usage-meter'

export function TraeUsageMeter({
  usage,
  display,
  roster = false,
  tight = false
}: {
  usage: NonNullable<TraeUsage>
  display: UsagePercentageDisplay
  roster?: boolean
  tight?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const credits =
    usage.status === 'available'
      ? t('auto.components.status.bar.StatusBar.a95969101f', '{{value0}} credits', {
          count: Number(usage.balance),
          defaultValue_one: '{{value0}} credit',
          value0: usage.balance
        })
      : usage.status === 'unlimited'
        ? t('auto.components.status.bar.tooltip.56c0d70577', 'Unlimited')
        : t('auto.components.status.bar.tooltip.f8b8dbed85', 'Usage unavailable')
  const remaining = usage.status === 'available' ? usage.remainingPercent : undefined
  return (
    <span
      className={
        roster
          ? 'flex w-full items-center gap-2.5 px-3.5 py-2.5 text-xs tabular-nums'
          : 'inline-flex items-center gap-1 tabular-nums'
      }
      title={`${TRAE_USAGE_LABEL} · ${credits}`}
    >
      <AgentIcon agent="trae" size={roster ? 14 : 13} />
      {roster && <span className="mr-auto whitespace-nowrap font-medium">{TRAE_USAGE_LABEL}</span>}
      {tight && remaining != null ? null : <span className="truncate">{credits}</span>}
      {remaining != null && (
        <>
          {roster && (
            <UsageBar usedPercent={100 - remaining} display={display} className="h-1 w-7" />
          )}
          <UsageValue usedPercent={100 - remaining} display={display} />
        </>
      )}
    </span>
  )
}
