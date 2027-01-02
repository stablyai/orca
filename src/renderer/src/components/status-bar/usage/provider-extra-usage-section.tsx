import { useContext } from 'react'
import type {
  ExtraUsageBalance,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import {
  formatCreditCount,
  roundCreditCount
} from '#shared/agent-usage/display/credit-count-format'
import { formatCurrencyAmount } from '#shared/agent-usage/display/currency-format'
import { isSpendWithoutLimit } from '#shared/agent-usage/display/usage-provider-windows'
import { getIntlLocale, translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatCompactExtraUsage } from './format-compact-extra-usage'
import { formatUsagePercentageLabel } from './usage-percentage-label'
import { usageFill } from './usage-health-tone'
import { FullSpentBarContext } from './usage-meter'
import { UsageReadingTooltip } from './UsageReadingTooltip'

function getExtraUsageLabel(
  provider: ProviderRateLimits['provider'],
  t: Translate = translate
): string {
  if (provider === 'claude') {
    return t('auto.components.status.bar.tooltip.7404abbece', 'Usage credits')
  }
  if (provider === 'opencode-go') {
    return t('auto.components.status.bar.tooltip.fbc80d8be2', 'Zen balance')
  }
  if (provider === 'codex') {
    return t('auto.components.status.bar.tooltip.f21b2ba897', 'Credits')
  }
  return t('auto.components.status.bar.tooltip.c03c61f53f', 'Balance')
}

function renderUncappedBalanceLine(balance: ExtraUsageBalance, t: Translate = translate): string {
  if (balance.unit === 'credits') {
    if (balance.unlimited) {
      return t('auto.components.status.bar.tooltip.56c0d70577', 'Unlimited')
    }
    const count = roundCreditCount(balance.balance)
    return t('auto.components.status.bar.tooltip.87b5bda4d3', '{{value0}} credits available', {
      count,
      defaultValue_one: '{{value0}} credit available',
      value0: formatCreditCount(count, getIntlLocale())
    })
  }
  if (balance.balance === null) {
    return ''
  }
  const currencyText = formatCurrencyAmount(balance.balance, balance.currencyCode, getIntlLocale())
  return t('auto.components.status.bar.tooltip.f6a27a3c0a', '{{value0}} available', {
    value0: currencyText
  })
}

export function ProviderExtraUsageSection({
  balance,
  provider,
  textClass,
  mutedClass,
  faintClass,
  emptyBarClass,
  usagePercentageDisplay
}: {
  balance: ExtraUsageBalance
  provider: ProviderRateLimits['provider']
  textClass: string
  mutedClass: string
  faintClass: string
  emptyBarClass: string
  usagePercentageDisplay: UsagePercentageDisplay
}): React.JSX.Element | null {
  const t = useTranslate()
  const locale = useIntlLocale()
  const label = getExtraUsageLabel(provider, t)
  const fullWhenSpent = useContext(FullSpentBarContext)
  if (balance.unit === 'credits') {
    return (
      <div className="space-y-1">
        <div className={`font-medium ${textClass}`}>{label}</div>
        <div className={mutedClass}>{renderUncappedBalanceLine(balance, t)}</div>
      </div>
    )
  }

  if (isSpendWithoutLimit(balance)) {
    return (
      <div className="space-y-1">
        <div className={`font-medium ${textClass}`}>
          {provider === 'radius'
            ? t('auto.components.status.bar.tooltip.radiusMonthToDate', 'Month to date')
            : t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')}
        </div>
        <div className={mutedClass}>{formatCompactExtraUsage(balance, t)}</div>
      </div>
    )
  }

  if (provider === 'opencode-go' && balance.balance === null) {
    const status =
      balance.disabledReason === 'refresh-failed'
        ? t('auto.components.status.bar.tooltip.e740f92596', 'Refresh failed')
        : t('auto.components.status.bar.tooltip.1292d4f2ee', 'Unavailable')
    return (
      <div className="space-y-1">
        <div className={`font-medium ${textClass}`}>{label}</div>
        <div className={mutedClass}>{status}</div>
        {balance.disabledReason === 'api-key-source' ? (
          <div className={faintClass}>
            {t(
              'auto.components.status.bar.provider.extra.usage.section.apiKeyBalanceUnavailable',
              'Balance is not included in this usage response.'
            )}
          </div>
        ) : null}
      </div>
    )
  }

  const capped =
    balance.spendLimit !== null && balance.spentPercent !== null && balance.spent !== null
  const balanceText =
    balance.balance === null
      ? null
      : formatCurrencyAmount(balance.balance, balance.currencyCode, locale)
  if (!capped) {
    const limitText =
      balance.spendLimit === null
        ? null
        : formatCurrencyAmount(balance.spendLimit, balance.currencyCode, locale)
    const limitLabel =
      limitText === null
        ? null
        : t(
            'auto.components.status.bar.provider.extra.usage.section.135d51c19f',
            'Limit {{value0}}',
            { value0: limitText }
          )
    if (balanceText === null && limitLabel === null) {
      return null
    }
    return (
      <div className="space-y-1">
        <div className={`font-medium ${textClass}`}>{label}</div>
        <div className={mutedClass}>
          {balanceText === null ? limitLabel : renderUncappedBalanceLine(balance, t)}
        </div>
      </div>
    )
  }

  const spentPct = balance.spentPercent ?? 0
  const health = usageFill(spentPct, usagePercentageDisplay, 'health', fullWhenSpent)
  // Why no green: this is overage spend against a money cap, not an allowance; only warn near the cap.
  const fill =
    health?.tone === 'healthy' ? usageFill(spentPct, usagePercentageDisplay, 'plain') : health
  const spent = formatCurrencyAmount(balance.spent ?? 0, balance.currencyCode, locale)
  const limit = formatCurrencyAmount(balance.spendLimit ?? 0, balance.currencyCode, locale)
  const usage = formatUsagePercentageLabel(spentPct, usagePercentageDisplay, t)
  const line = (
    <div className="space-y-1">
      <div className={`font-medium ${textClass}`}>{label}</div>
      <div
        data-usage-bar
        data-usage-tone={fill?.tone}
        className={`h-[6px] w-full overflow-hidden rounded-full ${fill ? emptyBarClass : ''}`}
      >
        <div
          className={`h-full rounded-full ${fill?.className ?? ''} transition-all duration-300`}
          style={{ width: `${fill?.width ?? 0}%` }}
        />
      </div>
      <div className={`flex justify-between ${mutedClass}`}>
        <span>{`${spent} / ${limit}`}</span>
        <span>{usage}</span>
      </div>
      {balanceText !== null ? (
        <div className={faintClass}>
          {t('auto.components.status.bar.tooltip.473d45cd0f', 'Balance {{value0}}', {
            value0: balanceText
          })}
        </div>
      ) : null}
    </div>
  )
  return (
    <UsageReadingTooltip read={() => `${label}: ${usage} · ${spent} / ${limit}`}>
      {line}
    </UsageReadingTooltip>
  )
}
