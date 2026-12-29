import type {
  ExtraUsageBalance,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  clampUsedPercent,
  getDisplayedUsagePercentage
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  formatCreditCount,
  roundCreditCount
} from '../../../../../shared/agent-usage/display/credit-count-format'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import { isSpendWithoutLimit } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatCompactExtraUsage } from './format-compact-extra-usage'
import { formatUsagePercentageLabel } from './usage-percentage-label'
import { getUsageHealthTone, PLAIN_USAGE_BAR_CLASS, usageBarClass } from './usage-health-tone'

// Why no green: this is overage spend against a money cap, not an allowance; only warn near the cap.
type SpendBarTone = 'plain' | 'warning' | 'urgent'

function getSpendBarTone(spentPct: number): SpendBarTone {
  const tone = getUsageHealthTone(spentPct)
  return tone === 'healthy' ? 'plain' : tone
}

export function getExtraUsageLabel(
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
  if (provider === 'kiro') {
    return t('auto.components.status.bar.tooltip.kiro.overage', 'Overage')
  }
  return t('auto.components.status.bar.tooltip.c03c61f53f', 'Balance')
}

export function renderUncappedBalanceLine(
  balance: ExtraUsageBalance,
  t: Translate = translate
): string {
  if (balance.unit === 'credits') {
    if (balance.unlimited) {
      return t('auto.components.status.bar.tooltip.56c0d70577', 'Unlimited')
    }
    const count = roundCreditCount(balance.balance)
    return t('auto.components.status.bar.tooltip.87b5bda4d3', '{{value0}} credits available', {
      count,
      defaultValue_one: '{{value0}} credit available',
      value0: formatCreditCount(count)
    })
  }
  if (balance.balance === null) {
    return ''
  }
  const currencyText = formatCurrencyAmount(balance.balance, balance.currencyCode)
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
  const label = getExtraUsageLabel(provider, t)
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
          {t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')}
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
    balance.balance === null ? null : formatCurrencyAmount(balance.balance, balance.currencyCode)
  if (!capped) {
    const limitText =
      balance.spendLimit === null
        ? null
        : formatCurrencyAmount(balance.spendLimit, balance.currencyCode)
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

  const spentPct = clampUsedPercent(balance.spentPercent ?? 0)
  const tone = getSpendBarTone(spentPct)
  const spent = formatCurrencyAmount(balance.spent ?? 0, balance.currencyCode)
  const limit = formatCurrencyAmount(balance.spendLimit ?? 0, balance.currencyCode)
  return (
    <div className="space-y-1">
      <div className={`font-medium ${textClass}`}>{label}</div>
      <div
        data-usage-bar
        data-usage-tone={tone}
        className={`h-[6px] w-full overflow-hidden rounded-full ${emptyBarClass}`}
      >
        <div
          className={`h-full rounded-full ${tone === 'plain' ? PLAIN_USAGE_BAR_CLASS : usageBarClass(spentPct)} transition-all duration-300`}
          style={{ width: `${getDisplayedUsagePercentage(spentPct, usagePercentageDisplay)}%` }}
        />
      </div>
      <div className={`flex justify-between ${mutedClass}`}>
        <span>{`${spent} / ${limit}`}</span>
        <span>{formatUsagePercentageLabel(spentPct, usagePercentageDisplay, t)}</span>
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
}
