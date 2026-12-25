import type { ModelPricingSource } from '#shared/agent-usage/pricing/custom-model-pricing'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import { formatCost, formatTokens } from './usage-formatters'

export type UsageBreakdownRow = {
  key: string
  label: string
  tokens: number
  sessions: number
  eventsOrTurns: number
  hasInferredPricing?: boolean
  estimatedCostUsd?: number | null
  pricingSource?: ModelPricingSource
  isExplicitZeroRate?: boolean
  canConfigurePricing?: boolean
}

type UsageBreakdownSectionProps = {
  title: string
  topLabel: string
  topValue: string | null | undefined
  rows: UsageBreakdownRow[]
  eventsOrTurns: 'events' | 'turns'
  onConfigureModelPricing?: (row: UsageBreakdownRow) => void
}

function sessionCountLabel(count: number, t: Translate = translate): string {
  return t('stats.usageBreakdown.sessions', '{{count}} sessions', {
    count,
    defaultValue_one: '{{count}} session'
  })
}

function activityCountLabel(
  count: number,
  unit: 'events' | 'turns',
  t: Translate = translate
): string {
  if (unit === 'turns') {
    return t('stats.usageBreakdown.turns', '{{count}} turns', {
      count,
      defaultValue_one: '{{count}} turn'
    })
  }
  return t('stats.usageBreakdown.events', '{{count}} events', {
    count,
    defaultValue_one: '{{count}} event'
  })
}

function usageRowCounts(row: UsageBreakdownRow, unit: 'events' | 'turns', t?: Translate): string {
  return `${sessionCountLabel(row.sessions, t)} • ${activityCountLabel(row.eventsOrTurns, unit, t)}`
}

function rowCostSuffix(row: UsageBreakdownRow, t: Translate): string {
  if (row.pricingSource === 'custom' && row.isExplicitZeroRate) {
    return ` • ${t('stats.usageBreakdown.customZeroCost', '$0.00 est. (custom $0 rate)')}`
  }
  if (row.estimatedCostUsd !== null && row.estimatedCostUsd !== undefined) {
    if (row.pricingSource === 'custom') {
      return ` • ${t('stats.usageBreakdown.customCostEstimate', '{{cost}} est. (custom)', {
        cost: formatCost(row.estimatedCostUsd)
      })}`
    }
    return ` • ${t('stats.usageBreakdown.costEstimate', '{{cost}} est.', {
      cost: formatCost(row.estimatedCostUsd)
    })}`
  }
  if (row.pricingSource === 'unpriced') {
    return ` • ${t('stats.usageBreakdown.unpriced', 'unpriced')}`
  }
  return ''
}

export function UsageBreakdownSection({
  title,
  topLabel,
  topValue,
  rows,
  eventsOrTurns,
  onConfigureModelPricing
}: UsageBreakdownSectionProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <section className="rounded-lg border border-border/60 bg-card/40 p-4">
      <div className="mb-3">
        <h4 className="text-sm font-semibold text-foreground">{title}</h4>
        <p className="text-xs text-muted-foreground">
          {topLabel}{' '}
          {topValue ?? t('auto.components.stats.UsageBreakdownSection.7765a4c3e1', 'n/a')}
        </p>
      </div>
      <div className="space-y-3">
        {rows.slice(0, 5).map((row) => (
          <div key={row.key} className="space-y-1">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="min-w-0 break-words text-foreground">{row.label}</span>
              <span className="shrink-0 text-muted-foreground">
                {formatTokens(row.tokens, intlLocale)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span>
                {usageRowCounts(row, eventsOrTurns, t)}
                {row.hasInferredPricing
                  ? ` ${t('auto.components.stats.UsageBreakdownSection.247c93ca92', '• inferred pricing')}`
                  : ''}
                {rowCostSuffix(row, t)}
              </span>
              {onConfigureModelPricing && row.canConfigurePricing ? (
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="h-auto p-0 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => onConfigureModelPricing(row)}
                >
                  {row.pricingSource === 'custom'
                    ? t('stats.usageBreakdown.editPrice', 'Edit price')
                    : row.pricingSource === 'unpriced'
                      ? t('stats.usageBreakdown.setPrice', 'Set price')
                      : t('stats.usageBreakdown.overridePrice', 'Override price')}
                </Button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
