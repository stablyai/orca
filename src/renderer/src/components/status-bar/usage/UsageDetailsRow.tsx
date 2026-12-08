import React from 'react'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatTimeAgo } from './provider-usage-panel'
import { UsageBar } from './usage-meter'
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
        </div>
      ) : null}
    </div>
  )
}

export function AccountTableWindowCells({
  account,
  ringKeys,
  display,
  canSignIn,
  onSignIn
}: {
  account: UsageDetailsAccountRow
  ringKeys: readonly string[]
  display: UsagePercentageDisplay
  canSignIn: boolean
  onSignIn: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const spanStyle = { gridColumn: '2 / -1' } as const

  if (account.status === 'loading') {
    return (
      <div style={spanStyle} className="flex items-center justify-end gap-1.5">
        <span className="h-[5px] w-[52px] animate-pulse rounded-full bg-foreground/10 motion-reduce:animate-none" />
        <span className="w-[34px]" />
      </div>
    )
  }
  if (account.status === 'failed') {
    return (
      <div style={spanStyle} className="flex items-center justify-end gap-1.5">
        <span
          className="h-[5px] w-[52px] rounded-full"
          style={{
            background: 'repeating-linear-gradient(135deg, #d97706 0 2px, transparent 2px 4px)'
          }}
        />
        <span className="w-[34px]" />
      </div>
    )
  }
  if (account.status === 'signedOut') {
    return (
      <div style={spanStyle} className="flex items-center justify-end">
        {canSignIn ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              onSignIn()
            }}
          >
            {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
          </Button>
        ) : (
          <span className="text-[11px] text-muted-foreground">
            {t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')}
          </span>
        )}
      </div>
    )
  }
  if (account.status === 'notChecked') {
    return (
      <div style={spanStyle} className="flex items-center justify-end">
        <span className="text-[11px] text-muted-foreground">
          {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'Not checked')}
        </span>
      </div>
    )
  }

  return (
    <>
      {ringKeys.map((key) => {
        const win = account.windows.find((w) => w.key === key)
        if (!win) {
          return (
            <div key={key} className="flex items-center justify-end text-xs text-muted-foreground">
              —
            </div>
          )
        }
        return (
          <div key={key} className="flex items-center justify-end gap-1.5">
            <UsageBar
              usedPercent={win.usedPercent}
              display={display}
              tone="health"
              trackClassName="bg-foreground/10"
              className={cn('h-[5px] w-[52px] shrink-0', account.stale && 'opacity-35')}
            />
            <span
              className={cn(
                'w-[34px] shrink-0 text-right text-xs tabular-nums',
                account.stale
                  ? 'font-normal text-muted-foreground'
                  : win.usedPercent >= 100
                    ? 'font-medium text-destructive'
                    : 'font-medium text-foreground'
              )}
            >
              {getDisplayedUsagePercentage(win.usedPercent, display)}%
            </span>
          </div>
        )
      })}
    </>
  )
}

export function AccountRowBars({
  account,
  ringKeys,
  display,
  canSignIn,
  onSignIn
}: {
  account: UsageDetailsAccountRow
  ringKeys: readonly string[]
  display: UsagePercentageDisplay
  canSignIn: boolean
  onSignIn: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (account.status === 'loading') {
    return (
      <div className="flex shrink-0 items-center gap-1">
        <span className="h-[5px] w-[60px] animate-pulse rounded-full bg-foreground/10 motion-reduce:animate-none" />
        <span className="w-[34px]" />
      </div>
    )
  }
  if (account.status === 'failed') {
    return (
      <div className="flex shrink-0 items-center gap-1">
        <span
          className="h-[5px] w-[60px] rounded-full"
          style={{
            background: 'repeating-linear-gradient(135deg, #d97706 0 2px, transparent 2px 4px)'
          }}
        />
        <span className="w-[34px]" />
      </div>
    )
  }
  if (account.status === 'signedOut') {
    return canSignIn ? (
      <Button
        type="button"
        variant="outline"
        size="xs"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onSignIn()
        }}
      >
        {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
      </Button>
    ) : (
      <span className="text-[11px] text-muted-foreground">
        {t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')}
      </span>
    )
  }
  if (account.status === 'notChecked') {
    return (
      <span className="shrink-0 text-[11px] text-muted-foreground">
        {t('auto.components.status.bar.UsageRosterPanel.notChecked', 'Not checked')}
      </span>
    )
  }

  const ordered = ringKeys
    .map((key) => account.windows.find((win) => win.key === key))
    .filter((win): win is NonNullable<typeof win> => win !== undefined)

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      {ordered.map((win) => (
        <div key={win.key} className="flex items-center gap-1">
          <UsageBar
            usedPercent={win.usedPercent}
            display={display}
            tone="health"
            trackClassName="bg-foreground/10"
            className={cn('h-[5px] w-[60px] shrink-0', account.stale && 'opacity-35')}
          />
          <span
            className={cn(
              'w-[34px] shrink-0 text-right text-xs tabular-nums',
              account.stale
                ? 'font-normal text-muted-foreground'
                : win.usedPercent >= 100
                  ? 'font-medium text-destructive'
                  : 'font-medium text-foreground'
            )}
          >
            {getDisplayedUsagePercentage(win.usedPercent, display)}%
          </span>
        </div>
      ))}
    </div>
  )
}
