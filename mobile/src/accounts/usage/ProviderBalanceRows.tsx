import type { PrepaidAccountBalance } from '../../../../src/shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '../../../../src/shared/agent-usage/display/currency-format'
import { formatPrepaidBalanceEntry } from '../../../../src/shared/agent-usage/display/prepaid-balance-format'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { Text } from '../../ui/components/Text'
import { View } from '../../ui/primitives'

/** Renders prepaid balance rows (e.g. DeepSeek USD/CNY balances) in mobile usage cards. */
export function ProviderBalanceRows({ balance }: { balance: PrepaidAccountBalance }) {
  const t = useMobileTranslation()

  if (balance.entries.length === 0) {
    return (
      <View className="mt-1 gap-1">
        <Text variant="caption" tone="muted" className="tabular-nums">
          {balance.available
            ? t('accounts.usage.noBalanceReported', 'No balance reported')
            : t('accounts.usage.insufficientBalance', 'Insufficient balance for API calls')}
        </Text>
      </View>
    )
  }

  return (
    <View className="mt-1 gap-1">
      {balance.entries.map((entry) => (
        <View key={entry.currencyCode} className="gap-0.5">
          <View className="flex-row items-baseline justify-between gap-2">
            <Text variant="caption" tone="muted">
              {balance.entries.length > 1
                ? t('accounts.usage.currencyBalance', 'Balance ({{currency}})', {
                    currency: entry.currencyCode
                  })
                : t('accounts.usage.balance', 'Balance')}
            </Text>
            <Text variant="headline" className="tabular-nums">
              {formatPrepaidBalanceEntry(entry)}
            </Text>
          </View>
          <Text variant="caption" tone="muted" className="tabular-nums">
            {t('accounts.usage.balanceBreakdown', 'Topped up {{toppedUp}} · Granted {{granted}}', {
              toppedUp: formatCurrencyAmount(entry.toppedUp, entry.currencyCode),
              granted: formatCurrencyAmount(entry.granted, entry.currencyCode)
            })}
          </Text>
        </View>
      ))}
      {!balance.available ? (
        <Text variant="caption" tone="warning">
          {t('accounts.usage.insufficientBalance', 'Insufficient balance for API calls')}
        </Text>
      ) : null}
    </View>
  )
}
