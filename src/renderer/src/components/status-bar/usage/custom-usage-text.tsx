import type React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { resolveClaudeAccountsUsageTemplate } from '../../../../../shared/status-bar/status-bar-usage-format'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { buildUsageFormatValues, renderUsageFormatTemplate } from './usage-format-template'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { withoutResetWindows, type ClaudeAccountUsageReading } from './claude-account-usage-format'

type CustomUsageTextProps = {
  template: string
  limits: ProviderRateLimits
  display: UsagePercentageDisplay
  now?: number
  /** Fills `{account}` in the per-account template. */
  account?: string
}

/** A chip's text in the user's Usage format. */
export function CustomUsageText({
  template,
  limits,
  display,
  now,
  account
}: CustomUsageTextProps): React.JSX.Element {
  const locale = useIntlLocale()
  const t = useTranslate()
  const values = buildUsageFormatValues(limits, { display, now, locale, t })
  return (
    <span className="whitespace-pre tabular-nums">
      {renderUsageFormatTemplate(template, account === undefined ? values : { ...values, account })}
    </span>
  )
}

/** Off-layout width of each account text, so the usage row can drop them before any chip changes. */
export function ClaudeAccountsUsageMeasures({
  readings,
  display,
  compactBar
}: {
  readings: readonly ClaudeAccountUsageReading[]
  display: UsagePercentageDisplay
  compactBar: boolean
}): React.JSX.Element | null {
  const template = useAppStoreKey('statusBarUsageFormat', resolveClaudeAccountsUsageTemplate)
  if (!template) {
    return null
  }
  // Why these gaps: they match the Claude chip's own gap, which spaces its account texts.
  return (
    <span
      data-measure-accounts=""
      className={compactBar ? 'inline-flex gap-[5px]' : 'inline-flex gap-1.5'}
    >
      {readings.map((reading) => (
        <span key={reading.key} data-measure-account="" className="inline-flex">
          <CustomUsageText
            template={template}
            limits={reading.limits}
            display={display}
            account={reading.alias}
          />
        </span>
      ))}
    </span>
  )
}

/** The opt-in per-account template, once per saved Claude account reading. */
export function ClaudeAccountsUsageText({
  template,
  readings,
  display,
  now
}: Omit<CustomUsageTextProps, 'limits' | 'account'> & {
  readings: readonly ClaudeAccountUsageReading[]
}): React.JSX.Element {
  // Why no clock means no filter: measuring and off-screen copies keep their widest form.
  const live = readings
    .map((reading) => ({
      ...reading,
      limits: now === undefined ? reading.limits : withoutResetWindows(reading.limits, now)
    }))
    .filter((reading) => hasUsageData(reading.limits))
  return (
    <>
      {live.map((reading) => (
        <CustomUsageText
          key={reading.key}
          template={template}
          limits={reading.limits}
          display={display}
          now={now}
          account={reading.alias}
        />
      ))}
    </>
  )
}
