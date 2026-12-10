import type React from 'react'
import type {
  ProviderApiSpend,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatApiSpend } from '../../../../../shared/agent-usage/display/api-spend-format'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { ProviderIcon } from './provider-usage-panel'
import { formatApiSpendChipTitle, formatApiSpendUnit } from './usage-chip-title'

/** "~$4.20 today" for an API-key login; the amount is muted when nothing ran today. */
export function ApiSpendChip({
  p,
  spend,
  className,
  compact,
  compactBar,
  hostLabel,
  measuring
}: {
  p: ProviderRateLimits
  spend: ProviderApiSpend
  className: string
  /** Narrow bar: the amount alone. */
  compact: boolean
  compactBar: boolean
  hostLabel?: string
  measuring: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const display = formatApiSpend(spend, locale)
  const title = measuring
    ? undefined
    : [formatApiSpendChipTitle(p, spend, t, locale), hostLabel].filter(Boolean).join('\n')
  const amountClass =
    display.kind === 'none' ? 'text-muted-foreground' : compactBar ? 'text-foreground' : undefined
  return (
    <span className={className} title={title}>
      <ProviderIcon provider={p.provider} size={12} />
      <span className="tabular-nums">
        <span className={amountClass}>{display.amount}</span>
        {compact ? null : (
          <span className="text-muted-foreground">{` ${formatApiSpendUnit(display, t)}`}</span>
        )}
      </span>
    </span>
  )
}
