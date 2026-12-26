import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { recomputeOn } from '@/lib/recompute-on'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { PluginUsageIcon } from './PluginUsageIcon'
import { PluginUsageProviderName } from './UsageRosterProviderName'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { ProviderRateLimitWindowSection } from './provider-usage-panel'
import { formatTimeAgo } from './provider-usage-labels'
import { DetailMetric } from './usage-roster-metrics'
import { UsageDisplayToggle } from './usage-meter'
import {
  pluginHeadline,
  pluginUsageStatus,
  type PluginUsageRosterProvider
} from './plugin-usage-roster-provider'

export function PluginUsageRow({
  p,
  display,
  mode,
  now
}: {
  p: PluginUsageRosterProvider
  display: UsagePercentageDisplay
  mode: StatusBarUsageMode
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const headline = pluginHeadline(p)
  const windows = mode === 'compact' && headline ? [headline] : p.windows
  const status = pluginUsageStatus(p, t)
  const name = (
    <div className="flex min-w-0 items-center gap-2 text-[13px]">
      <PluginUsageIcon src={p.pluginIconSrc} />
      <PluginUsageProviderName provider={p} />
    </div>
  )
  return (
    <ProviderDetailsMenu
      provider={null}
      asSubmenu
      ariaLabel={p.pluginLabel}
      triggerContent={
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2">
          {name}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            {windows.map((w) => (
              <DetailMetric
                key={w.key}
                section={{ label: w.rosterLabel, window: w }}
                label={w.estimated ? `≈ ${w.rosterLabel}` : w.rosterLabel}
                display={display}
                title={w.rosterLabel}
              />
            ))}
          </div>
          {status && (
            <span className="wrap-anywhere text-[11px] text-muted-foreground">{status}</span>
          )}
        </div>
      }
      topContent={
        <div className="space-y-3 p-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            {name}
            <UsageDisplayToggle asMenuItem />
          </div>
          <PluginUpdateAge updatedAt={p.updatedAt} />
          {p.status !== 'unavailable' &&
            p.accounts.map((account) => (
              <div className="space-y-2" key={account.label}>
                <div className="wrap-anywhere font-medium">
                  {account.label}
                  {account.plan ? ` · ${account.plan}` : null}
                </div>
                {account.windows.map((w) => (
                  <div key={w.key}>
                    <ProviderRateLimitWindowSection
                      window={w}
                      label={w.estimated ? `≈ ${w.label}` : w.label}
                      textClass="text-foreground"
                      mutedClass="text-muted-foreground"
                      emptyBarClass="bg-muted"
                      usagePercentageDisplay={display}
                      now={now}
                    />
                    {w.amount && (w.resetsAt === null || w.resetsAt > now) && (
                      <div className="mt-1 wrap-anywhere text-muted-foreground tabular-nums">
                        {t('auto.components.status.bar.usageUnitLabel.used', 'Used')}{' '}
                        {w.estimated && '≈'}
                        {w.amount.used.toLocaleString(locale, { maximumSignificantDigits: 17 })}
                        {' / '}
                        {w.amount.total.toLocaleString(locale, {
                          maximumSignificantDigits: 17
                        })}{' '}
                        {w.amount.unit}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))}
          {status && <div className="wrap-anywhere text-muted-foreground">{status}</div>}
        </div>
      }
    />
  )
}

function PluginUpdateAge({ updatedAt }: { updatedAt: number }): React.JSX.Element {
  const t = useTranslate()
  const minute = useNow(60_000)
  return (
    <div className="text-muted-foreground">
      {t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
        time: recomputeOn([minute], () => formatTimeAgo(updatedAt, t))
      })}
    </div>
  )
}
