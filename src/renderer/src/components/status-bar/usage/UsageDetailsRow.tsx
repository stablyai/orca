import React from 'react'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatTimeAgo } from './provider-usage-panel'
import {
  formatRunOutTimestamp,
  type UsageDetailsAccountRow,
  type UsageDetailsWindowPool
} from './usage-details-model'

export function RunOutCaption({
  wp,
  anyLoading,
  now
}: {
  wp: UsageDetailsWindowPool
  anyLoading: boolean
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (anyLoading) {
    return (
      <span className="mt-0.5 inline-block h-[9px] w-[92px] animate-pulse rounded bg-foreground/10 motion-reduce:animate-none" />
    )
  }
  const { estimate } = wp
  if (estimate.kind === 'out') {
    return (
      <span className="text-status-warning-text">
        {t('auto.components.status.bar.UsageDetails.runsOut', 'Runs out {{when}}', {
          when: formatRunOutTimestamp(estimate.at, now, intlLocale)
        })}
      </span>
    )
  }
  if (estimate.kind === 'limit') {
    return (
      <>
        <span className="text-destructive">
          {t('auto.components.status.bar.UsageDetails.limitReached', 'Limit reached')}
        </span>
        {estimate.resetsAt !== null ? (
          <span className="text-muted-foreground">
            {t('auto.components.status.bar.UsageDetails.resetsAt', 'Resets {{when}}', {
              when: formatRunOutTimestamp(estimate.resetsAt, now, intlLocale)
            })}
          </span>
        ) : null}
      </>
    )
  }
  const copy =
    estimate.kind === 'early'
      ? t('auto.components.status.bar.UsageDetails.tooEarly', 'Too early to estimate')
      : estimate.kind === 'lasts'
        ? t('auto.components.status.bar.UsageDetails.lastsUntilReset', 'Lasts until reset')
        : t('auto.components.status.bar.UsageDetails.noReading', 'No reading')
  return <span className="text-muted-foreground">{copy}</span>
}

export function RowFactsTooltipContent({
  account,
  display,
  now
}: {
  account: UsageDetailsAccountRow
  display: UsagePercentageDisplay
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (account.status === 'failed') {
    return (
      <span>
        {account.errorMessage ||
          t('auto.components.status.bar.UsageDetails.noReading', 'No reading')}
      </span>
    )
  }
  if (account.status === 'signedOut') {
    return <span>{t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')}</span>
  }
  if (account.status === 'notChecked') {
    return (
      <span>
        {t(
          'auto.components.status.bar.UsageDetails.notCheckedTooltip',
          'Not checked · updates when the agent runs'
        )}
      </span>
    )
  }
  if (account.status === 'loading') {
    return (
      <span>{t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')}</span>
    )
  }
  const unit = (
    display === 'used'
      ? t('auto.components.status.bar.AccountSwitchList.used', 'Used')
      : t('auto.components.status.bar.AccountSwitchList.left', 'Left')
  ).toLowerCase()
  return (
    <table className="border-collapse text-[11px]">
      <tbody>
        {account.windows.map((win) => (
          <tr key={win.key}>
            <td className="pr-2.5">{win.label}</td>
            <td className="pr-2.5 text-right tabular-nums">
              {getDisplayedUsagePercentage(win.usedPercent, display)}% {unit}
            </td>
            <td>
              {win.resetsAt !== null
                ? t('auto.components.status.bar.UsageDetails.resetsAt', 'Resets {{when}}', {
                    when: formatRunOutTimestamp(win.resetsAt, now, intlLocale)
                  })
                : ''}
            </td>
          </tr>
        ))}
        {account.updatedAt > 0 ? (
          <tr>
            <td colSpan={3} className="pt-0.5 opacity-80">
              {t('auto.components.status.bar.UsageDetails.readAgo', 'Read {{time}}', {
                time: formatTimeAgo(account.updatedAt, t)
              })}
              {account.staleReason ? ` · ${account.staleReason}` : null}
            </td>
          </tr>
        ) : null}
      </tbody>
    </table>
  )
}

export function RingSegmentTooltipContent({
  account,
  windowKey,
  dotClass,
  display,
  now
}: {
  account: UsageDetailsAccountRow
  windowKey: string
  dotClass: string | null
  display: UsagePercentageDisplay
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const win = account.windows.find((w) => w.key === windowKey)
  const unit = (
    display === 'used'
      ? t('auto.components.status.bar.AccountSwitchList.used', 'Used')
      : t('auto.components.status.bar.AccountSwitchList.left', 'Left')
  ).toLowerCase()

  return (
    <div className="space-y-0.5 text-[11px]">
      <div className="flex items-center gap-1.5 font-medium">
        {dotClass ? (
          <span aria-hidden className={cn('size-2 shrink-0 rounded-[2px]', dotClass)} />
        ) : null}
        <span>{account.label}</span>
        {account.sub ? <span className="font-normal opacity-75">· {account.sub}</span> : null}
      </div>
      {win ? (
        <div className="flex items-center gap-2 tabular-nums">
          <span>
            {getDisplayedUsagePercentage(win.usedPercent, display)}% {unit}
          </span>
          {win.resetsAt !== null ? (
            <span className="opacity-80">
              {t('auto.components.status.bar.UsageDetails.resetsAt', 'Resets {{when}}', {
                when: formatRunOutTimestamp(win.resetsAt, now, intlLocale)
              })}
            </span>
          ) : null}
        </div>
      ) : null}
      {account.updatedAt > 0 ? (
        <div className="opacity-75">
          {t('auto.components.status.bar.UsageDetails.readAgo', 'Read {{time}}', {
            time: formatTimeAgo(account.updatedAt, t)
          })}
          {account.staleReason ? ` · ${account.staleReason}` : null}
        </div>
      ) : null}
    </div>
  )
}
