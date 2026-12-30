import type { MistralVibeUsageDailyPoint } from '#shared/agent-usage/analytics/mistral-vibe-usage-types'
import { vibeCostLabel } from './vibe-cost-label'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { UsageDailyTokenChart } from './UsageDailyTokenChart'

type MistralVibeDailyChartProps = {
  daily: MistralVibeUsageDailyPoint[]
}

export function MistralVibeDailyChart({ daily }: MistralVibeDailyChartProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()

  return (
    <UsageDailyTokenChart
      title={t('auto.components.stats.MistralVibeDailyChart.609aa96e8b', 'Daily usage')}
      description={t(
        'auto.components.stats.MistralVibeDailyChart.c756cda6a8',
        'Input, output and cache-read tokens by day.'
      )}
      tokensLabel={t('auto.components.stats.MistralVibeDailyChart.e4bdcf0071', 'tokens')}
      daily={daily}
      dayDetail={(row) => vibeCostLabel(row, t, intlLocale)}
      firstSeriesAt="top"
      total={(entry) => entry.totalTokens}
      series={[
        {
          key: 'input',
          label: t('auto.components.stats.MistralVibeDailyChart.99a91d3143', 'Input'),
          value: (entry) => Math.max(0, entry.inputTokens - entry.cachedInputTokens),
          className: 'bg-sky-500/80'
        },
        {
          key: 'output',
          label: t('auto.components.stats.MistralVibeDailyChart.7b596a88b2', 'Output'),
          value: (entry) => entry.outputTokens,
          tooltipValue: (entry) => entry.outputTokens,
          className: 'bg-emerald-500/80'
        },
        {
          key: 'cached-input',
          label: t('auto.components.stats.MistralVibeDailyChart.c646e1783c', 'Cached input'),
          value: (entry) => entry.cachedInputTokens,
          className: 'bg-amber-500/70'
        }
      ]}
    />
  )
}
