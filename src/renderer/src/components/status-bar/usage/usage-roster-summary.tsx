import type { Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'

export function getOllamaUsageSummary(
  p: ProviderRateLimits,
  t: Translate,
  intlLocale: string
): string | null {
  if (p.provider !== 'ollama') {
    return null
  }
  const spend = p.ollamaUsageTotals?.spentUsd
  if (spend != null) {
    return t('auto.components.status.bar.UsageRosterPanel.ollamaSpend', '${{value0}} spent (30d)', {
      value0: spend.toFixed(2)
    })
  }
  const requestCount = p.ollamaUsageTotals?.requestCount
  if (requestCount != null) {
    return t(
      'auto.components.status.bar.UsageRosterPanel.ollamaRequests',
      '{{value0}} requests (30d)',
      { value0: requestCount.toLocaleString(intlLocale) }
    )
  }
  const balance = p.extraUsage?.unit === 'currency' ? p.extraUsage.balance : null
  return balance != null
    ? t('auto.components.status.bar.UsageRosterPanel.ollamaBalance', '${{value0}} left', {
        value0: balance.toFixed(2)
      })
    : null
}
