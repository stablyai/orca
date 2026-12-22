import React from 'react'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  usageSummaryWithoutResetWindows,
  withoutResetWindows
} from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { buildUsageFormatValues, renderUsageFormatTemplate } from './usage-format-template'

/** A chip's custom text; a limit that has reset reads like one the provider never reported. */
export function CustomUsageText({
  template,
  p,
  expiryNow,
  display,
  now
}: {
  template: string
  p: ProviderRateLimits
  expiryNow: number
  display: UsagePercentageDisplay
  now?: number
}): React.JSX.Element {
  const locale = useIntlLocale()
  const t = useTranslate()
  // `{5h}` is one number, so it needs the summary; `{buckets}` lists every live limit by name.
  const { buckets } = withoutResetWindows(p, expiryNow)
  const summary = usageSummaryWithoutResetWindows(p, expiryNow)
  return (
    <span className="whitespace-pre tabular-nums">
      {renderUsageFormatTemplate(
        template,
        buildUsageFormatValues(summary, { buckets, display, now, locale, t })
      )}
    </span>
  )
}
