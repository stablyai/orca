import { Text, View } from 'react-native'
import type { PrepaidAccountBalance } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '#shared/agent-usage/display/currency-format'
import { formatPrepaidBalanceEntry } from '#shared/agent-usage/display/prepaid-balance-format'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

/** Renders prepaid balance rows (e.g. DeepSeek USD/CNY balances) in mobile usage cards. */
export function ProviderBalanceRows({ balance }: { balance: PrepaidAccountBalance }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())

  if (balance.entries.length === 0) {
    return (
      <View style={styles.container}>
        <Text style={styles.breakdown}>
          {balance.available
            ? t('accounts.usage.noBalanceReported', 'No balance reported')
            : t('accounts.usage.insufficientBalance', 'Insufficient balance for API calls')}
        </Text>
      </View>
    )
  }

  return (
    <View style={styles.container}>
      {balance.entries.map((entry) => (
        <View key={entry.currencyCode} style={styles.entry}>
          <View style={styles.row}>
            <Text style={styles.label}>
              {balance.entries.length > 1
                ? t('accounts.usage.currencyBalance', 'Balance ({{currency}})', {
                    currency: entry.currencyCode
                  })
                : t('accounts.usage.balance', 'Balance')}
            </Text>
            <Text style={styles.total}>{formatPrepaidBalanceEntry(entry, intlLocale)}</Text>
          </View>
          {entry.toppedUp !== undefined && entry.granted !== undefined ? (
            <Text style={styles.breakdown}>
              {t(
                'accounts.usage.balanceBreakdown',
                'Topped up {{toppedUp}} · Granted {{granted}}',
                {
                  toppedUp: formatCurrencyAmount(entry.toppedUp, entry.currencyCode, intlLocale),
                  granted: formatCurrencyAmount(entry.granted, entry.currencyCode, intlLocale)
                }
              )}
            </Text>
          ) : null}
        </View>
      ))}
      {!balance.available ? (
        <Text style={styles.warning}>
          {t('accounts.usage.insufficientBalance', 'Insufficient balance for API calls')}
        </Text>
      ) : null}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    gap: spacing.xs,
    marginTop: spacing.xs
  },
  entry: {
    gap: 2
  },
  row: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: spacing.sm
  },
  label: {
    ...type.meta,
    color: colors.textSecondary
  },
  total: {
    ...type.rowValue,
    fontWeight: '600',
    color: colors.textPrimary,
    fontVariant: ['tabular-nums']
  },
  breakdown: {
    ...type.meta,
    color: colors.textMuted,
    fontVariant: ['tabular-nums']
  },
  warning: {
    ...type.meta,
    color: colors.statusAmberText
  }
}))
