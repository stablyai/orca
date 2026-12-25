import type { PrepaidAccountBalance } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import { formatPrepaidBalanceEntry } from '../../../../../shared/agent-usage/display/prepaid-balance-format'
import { useTranslate } from '@/i18n/use-translate'

export function PrepaidBalanceDetails({
  balance,
  textClass = 'text-foreground',
  mutedClass = 'text-muted-foreground',
  faintClass = 'text-muted-foreground/80'
}: {
  balance: PrepaidAccountBalance
  textClass?: string
  mutedClass?: string
  faintClass?: string
}): React.JSX.Element {
  const t = useTranslate()

  if (balance.entries.length === 0) {
    return (
      <div className="space-y-1">
        <div className={`font-medium ${textClass}`}>
          {t('auto.components.status.bar.prepaidBalance.balanceTitle', 'Balance')}
        </div>
        <div className={mutedClass}>
          {balance.available
            ? t('auto.components.status.bar.prepaidBalance.noBalanceEntries', 'No balance reported')
            : t(
                'auto.components.status.bar.prepaidBalance.insufficientBalance',
                'Insufficient balance for API calls'
              )}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-2.5">
      {balance.entries.map((entry) => (
        <div key={entry.currencyCode} className="space-y-0.5">
          <div className="flex items-baseline justify-between gap-2">
            <span className={`font-semibold ${textClass}`}>
              {balance.entries.length > 1
                ? t(
                    'auto.components.status.bar.prepaidBalance.currencyBalance',
                    'Balance ({{currency}})',
                    { currency: entry.currencyCode }
                  )
                : t('auto.components.status.bar.prepaidBalance.balanceTitle', 'Balance')}
            </span>
            <span className={`shrink-0 font-semibold tabular-nums ${textClass}`}>
              {formatPrepaidBalanceEntry(entry)}
            </span>
          </div>
          {entry.reserved !== undefined ? (
            entry.reserved > 0 || balance.concurrency ? (
              <div
                className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums ${mutedClass}`}
              >
                {entry.reserved > 0 ? (
                  <span>
                    {t(
                      'auto.components.status.bar.prepaidBalance.reserved',
                      'Reserved {{amount}}',
                      {
                        amount: formatCurrencyAmount(entry.reserved, entry.currencyCode)
                      }
                    )}
                  </span>
                ) : null}
                {balance.concurrency ? (
                  <span>
                    {t(
                      'auto.components.status.bar.prepaidBalance.concurrency',
                      'Concurrency {{inUse}}/{{limit}}',
                      {
                        inUse: balance.concurrency.inUse,
                        limit: balance.concurrency.limit
                      }
                    )}
                  </span>
                ) : null}
              </div>
            ) : null
          ) : (
            <div
              className={`flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums ${mutedClass}`}
            >
              <span>
                {t('auto.components.status.bar.prepaidBalance.toppedUp', 'Topped up {{amount}}', {
                  amount: formatCurrencyAmount(entry.toppedUp, entry.currencyCode)
                })}
              </span>
              <span>
                {t('auto.components.status.bar.prepaidBalance.granted', 'Granted {{amount}}', {
                  amount: formatCurrencyAmount(entry.granted, entry.currencyCode)
                })}
              </span>
            </div>
          )}
        </div>
      ))}
      {!balance.available ? (
        <div className={faintClass}>
          {t(
            'auto.components.status.bar.prepaidBalance.insufficientBalance',
            'Insufficient balance for API calls'
          )}
        </div>
      ) : null}
    </div>
  )
}

export function PrepaidBalanceRosterSummary({
  balance
}: {
  balance: PrepaidAccountBalance
}): React.JSX.Element {
  const t = useTranslate()
  if (balance.entries.length === 0) {
    return (
      <span className="text-[11px] text-muted-foreground">
        {balance.available
          ? t('auto.components.status.bar.prepaidBalance.noBalanceEntries', 'No balance reported')
          : t(
              'auto.components.status.bar.prepaidBalance.insufficientBalance',
              'Insufficient balance for API calls'
            )}
      </span>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-[30px] tabular-nums">
      {balance.entries.map((entry) => (
        <span key={entry.currencyCode} className="inline-flex items-center gap-1.5 text-[11px]">
          <span className="font-medium text-foreground">{formatPrepaidBalanceEntry(entry)}</span>
          {entry.reserved !== undefined ? (
            entry.reserved > 0 ? (
              <span className="text-muted-foreground">
                {t(
                  'auto.components.status.bar.prepaidBalance.reservedShort',
                  '({{reserved}} reserved)',
                  {
                    reserved: formatCurrencyAmount(entry.reserved, entry.currencyCode)
                  }
                )}
              </span>
            ) : null
          ) : entry.granted > 0 && entry.toppedUp > 0 ? (
            <span className="text-muted-foreground">
              {t(
                'auto.components.status.bar.prepaidBalance.splitShort',
                '({{toppedUp}} topped up · {{granted}} granted)',
                {
                  toppedUp: formatCurrencyAmount(entry.toppedUp, entry.currencyCode),
                  granted: formatCurrencyAmount(entry.granted, entry.currencyCode)
                }
              )}
            </span>
          ) : null}
        </span>
      ))}
      {balance.concurrency ? (
        <span className="text-[11px] text-muted-foreground">
          {t(
            'auto.components.status.bar.prepaidBalance.concurrencyShort',
            '{{inUse}}/{{limit}} concurrent',
            {
              inUse: balance.concurrency.inUse,
              limit: balance.concurrency.limit
            }
          )}
        </span>
      ) : null}
      {!balance.available ? (
        <span className="text-[11px] text-muted-foreground">
          {t('auto.components.status.bar.prepaidBalance.insufficientShort', 'Insufficient balance')}
        </span>
      ) : null}
    </div>
  )
}
