import type { PluginUsageReading as Reading } from '#shared/plugins/contributions/plugin-usage-provider-contribution'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { USAGE_ROW_LEVELS, type UsageChipFacts } from '../composition/status-bar-usage-collapse'
import { UsageReadingTooltip } from './UsageReadingTooltip'

function formatPluginUsagePercent(
  usedPercent: number,
  display: UsagePercentageDisplay,
  locale: string
): string {
  return new Intl.NumberFormat(locale, { style: 'percent' }).format(
    getDisplayedUsagePercentage(usedPercent, display) / 100
  )
}

export function PluginUsageChip({
  reading,
  display,
  measuring
}: {
  reading: Reading
  display: UsagePercentageDisplay
  measuring?: boolean
}) {
  const percent = formatPluginUsagePercent(reading.usedPercent, display, useIntlLocale())
  const chip = (
    <span className="inline-flex items-center gap-1 text-2xs tabular-nums">
      <span className="max-w-20 truncate text-muted-foreground">{reading.title}</span>
      <span>{percent}</span>
    </span>
  )
  return measuring ? (
    chip
  ) : (
    <UsageReadingTooltip read={() => `${reading.title}: ${percent}`}>{chip}</UsageReadingTooltip>
  )
}

// @protected-copy scope=file
export function PluginUsageRows({
  readings,
  display
}: {
  readings: readonly Reading[]
  display: UsagePercentageDisplay
}) {
  const t = useTranslate()
  const locale = useIntlLocale()
  if (readings.length === 0) {
    return null
  }
  return (
    <div aria-label={t('statusBar.usage.pluginProviders', 'Plugin usage')} role="group">
      <div className="px-3.5 pt-2 text-2xs text-muted-foreground">
        {t('statusBar.usage.pluginProviders', 'Plugin usage')}
      </div>
      {readings.map((reading) => (
        <div
          key={reading.key}
          className="flex min-w-0 items-center justify-between gap-2 px-3.5 py-2.5"
        >
          <span className="truncate font-medium text-foreground">{reading.title}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {formatPluginUsagePercent(reading.usedPercent, display, locale)}
          </span>
        </div>
      ))}
    </div>
  )
}

export function pluginUsageChipFacts(readings: readonly Reading[]): UsageChipFacts[] {
  return readings.map(({ key }) => ({
    provider: key,
    urgent: false,
    percentage: [true, true, true]
  }))
}

export function pluginUsageDescriptions(
  readings: readonly Reading[],
  display: UsagePercentageDisplay,
  locale: string
): string[] {
  return readings.map(
    ({ title, usedPercent }) =>
      `${title}: ${formatPluginUsagePercent(usedPercent, display, locale)}`
  )
}

export function PluginUsageMeasurements({
  readings,
  display
}: {
  readings: readonly Reading[]
  display: UsagePercentageDisplay
}) {
  return readings.flatMap((reading) =>
    USAGE_ROW_LEVELS.map((_, index) => (
      <span
        key={`${reading.key}-${index}`}
        data-measure-chip={reading.key}
        data-measure-level={index}
        className="inline-flex"
      >
        <PluginUsageChip reading={reading} display={display} measuring />
      </span>
    ))
  )
}
