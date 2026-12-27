import { formatTimeAgo } from './provider-usage-labels'
import React from 'react'
import { AccountStateMark } from '@/components/provider-accounts/AccountStateMark'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import type { UsageDetailsAccountRow, UsageDetailsAgentSection } from './usage-details-model'
import { UsageDetailsWaitingAccount } from './UsageDetailsWaiting'
import { RowFactsTooltipContent } from './UsageDetailsRow'
import { UsageBar } from './usage-meter'
import {
  buildAccountColorOrder,
  USAGE_ACCOUNT_CHART_DOT,
  usageAccountColorIndex
} from './usage-trend-series'

function AccountStatusCell({
  account,
  canSignIn,
  onSignIn,
  compact = false
}: {
  account: UsageDetailsAccountRow
  canSignIn: boolean
  onSignIn: () => void
  compact?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const dim = account.paused ? 'opacity-60' : undefined
  if (account.status === 'loading') {
    return (
      <span
        className={cn(
          'h-[5px] w-[52px] shrink-0 animate-pulse rounded-full bg-foreground/10 motion-reduce:animate-none',
          dim
        )}
      />
    )
  }
  if (account.unavailable) {
    return (
      <span className={cn('text-right text-[11px] text-muted-foreground', dim)}>
        {t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable')}
      </span>
    )
  }
  if (account.status === 'failed') {
    return (
      <span
        className={cn('h-[5px] w-[52px] shrink-0 rounded-full', dim)}
        style={{
          background:
            'repeating-linear-gradient(135deg, var(--status-warning) 0 2px, transparent 2px 4px)'
        }}
      />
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
      <span className={cn('shrink-0 text-[11px] text-muted-foreground', dim)}>
        {t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')}
      </span>
    )
  }
  if (account.status === 'notChecked') {
    return (
      <span
        className={cn('shrink-0 text-[11px] text-muted-foreground', compact && 'text-right', dim)}
      >
        {t('auto.components.status.bar.UsageDetails.notChecked', 'Not checked')}
      </span>
    )
  }
  return null
}

function AccountWindowBar({
  usedPercent,
  display,
  stale,
  barFillClassName,
  barWidthClass,
  pctWidthClass,
  textClass
}: {
  usedPercent: number
  display: UsagePercentageDisplay
  stale: boolean
  barFillClassName: string
  barWidthClass: string
  pctWidthClass: string
  textClass: string
}): React.JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1">
      <UsageBar
        usedPercent={usedPercent}
        display={display}
        tone="plain"
        fillClassName={barFillClassName}
        trackClassName="bg-foreground/10"
        className={cn('h-[5px] shrink-0', barWidthClass, stale && 'opacity-35')}
      />
      <span
        className={cn(
          'shrink-0 text-right tabular-nums',
          pctWidthClass,
          textClass,
          stale
            ? 'font-normal text-muted-foreground'
            : usedPercent >= 100
              ? 'font-medium text-destructive'
              : 'font-medium text-foreground'
        )}
      >
        {getDisplayedUsagePercentage(usedPercent, display)}%
      </span>
    </span>
  )
}

export function UsageDetailsAccountTable({
  section,
  reserveSpace,
  selectedWindowKey,
  display,
  now,
  highlightedAccountId,
  openRowTipKey,
  suppressedResetKey,
  resetAction,
  canSignIn,
  onSignIn,
  onOpenAccounts,
  onHoverAccount,
  onOpenRowTipKeyChange,
  onSuppressedResetKeyChange
}: {
  section: UsageDetailsAgentSection
  reserveSpace: boolean
  selectedWindowKey?: string
  display: UsagePercentageDisplay
  now: number
  highlightedAccountId: string | null
  openRowTipKey: string | null
  suppressedResetKey: string | null
  resetAction: React.ReactNode
  canSignIn: boolean
  onSignIn: () => void
  onOpenAccounts?: () => void
  onHoverAccount: (accountId: string | null) => void
  onOpenRowTipKeyChange: (updater: (prev: string | null) => string | null) => void
  onSuppressedResetKeyChange: (updater: (prev: string | null) => string | null) => void
}): React.JSX.Element {
  const t = useTranslate()
  const matchedPool =
    selectedWindowKey !== undefined
      ? section.pools.find((p) => p.key === selectedWindowKey)
      : undefined
  const visiblePools = matchedPool ? [matchedPool] : section.pools
  const ringKeys = visiblePools.map((p) => p.key)
  const accountColorOrder = buildAccountColorOrder(section.accounts)
  const stackedWindows = visiblePools.length > 2
  const colCount = Math.max(1, visiblePools.length)

  return (
    <div
      data-usage-account-table={section.provider}
      className={cn(
        'min-w-0 border-t border-border/80 @min-[760px]:-ml-4 @min-[760px]:border-t-0 @min-[760px]:border-l',
        reserveSpace && 'h-32 overflow-y-auto scrollbar-sleek @min-[760px]:h-64'
      )}
    >
      {visiblePools.length === 2 ? (
        <div
          className="grid items-center gap-x-2 border-b border-border/70 px-3 py-1.5 text-[11px] font-medium text-muted-foreground"
          style={{ gridTemplateColumns: 'minmax(0, 1fr) repeat(2, 98px)' }}
        >
          <span />
          {visiblePools.map((wp) => (
            <span key={wp.key} className="text-right">
              {wp.label}
            </span>
          ))}
        </div>
      ) : null}
      {section.accounts.map((account, accountIdx) => {
        if (section.waiting) {
          return (
            <UsageDetailsWaitingAccount
              key={account.id}
              index={accountIdx}
              hasSecondLine={account.sub !== null}
            />
          )
        }
        const rowKey = `${section.provider}:${account.id}`
        const dotClass =
          USAGE_ACCOUNT_CHART_DOT[usageAccountColorIndex(account.id, accountColorOrder, accountIdx)]
        const hasReading = account.status === 'ok' && account.windows.length > 0
        const dim = account.paused ? 'opacity-60' : undefined
        const readAt =
          account.lastPeriod?.updatedAt ??
          account.windows.find((w) => w.key === selectedWindowKey)?.updatedAt ??
          account.windows[0]?.updatedAt
        const statusNode = account.lastPeriod ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            {getDisplayedUsagePercentage(account.lastPeriod.usedPercent, display)}%
          </span>
        ) : (
          <AccountStatusCell
            account={account}
            canSignIn={canSignIn}
            onSignIn={onSignIn}
            compact={stackedWindows}
          />
        )
        const identity = (
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              aria-hidden
              data-usage-account-dot={account.id}
              className={cn(
                'size-2 shrink-0 rounded-[2px]',
                hasReading ? dotClass : 'border border-muted-foreground/50 bg-transparent',
                dim
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className={cn('flex min-w-0 items-center gap-1', dim)}>
                  <span className="truncate">{account.label || section.name}</span>
                </span>
                <AccountStateMark active={account.active} paused={account.paused === true} />
              </span>
              {readAt ? (
                <span className="truncate text-3xs leading-tight text-muted-foreground">
                  {t('auto.components.status.bar.UsageDetails.readAgo', 'Read {{time}}', {
                    time: formatTimeAgo(readAt, t)
                  })}
                </span>
              ) : account.sub ? (
                <span className={cn('truncate text-3xs leading-tight text-muted-foreground', dim)}>
                  {account.sub}
                </span>
              ) : null}
            </span>
            {account.active && resetAction ? (
              <span
                className="shrink-0 empty:hidden"
                // Why: the reset is its own action, not a click on the row.
                onClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
                onMouseEnter={() => onSuppressedResetKeyChange(() => rowKey)}
                onMouseLeave={() =>
                  onSuppressedResetKeyChange((prev) => (prev === rowKey ? null : prev))
                }
                onFocus={() => onSuppressedResetKeyChange(() => rowKey)}
                onBlur={() => onSuppressedResetKeyChange((prev) => (prev === rowKey ? null : prev))}
              >
                {resetAction}
              </span>
            ) : null}
          </div>
        )

        return (
          <Tooltip
            key={account.id}
            open={openRowTipKey === rowKey && suppressedResetKey !== rowKey}
            onOpenChange={(next) =>
              onOpenRowTipKeyChange((prev) => (next ? rowKey : prev === rowKey ? null : prev))
            }
          >
            <TooltipTrigger asChild>
              <div
                data-usage-details-row={rowKey}
                data-paused={account.paused ? 'true' : undefined}
                className={cn(
                  stackedWindows
                    ? 'min-h-[44px] px-3 py-1.5 hover:bg-accent/60'
                    : 'grid min-h-[44px] items-center gap-x-2 px-3 py-1.5 hover:bg-accent/60',
                  accountIdx > 0 && 'border-t border-border/60',
                  highlightedAccountId === account.id && 'bg-accent/60',
                  onOpenAccounts && 'cursor-pointer outline-none focus-visible:bg-accent/60'
                )}
                {...(onOpenAccounts
                  ? {
                      role: 'button',
                      tabIndex: 0,
                      onClick: onOpenAccounts,
                      onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
                        if (
                          event.target === event.currentTarget &&
                          (event.key === 'Enter' || event.key === ' ')
                        ) {
                          event.preventDefault()
                          onOpenAccounts()
                        }
                      }
                    }
                  : {})}
                style={
                  stackedWindows
                    ? undefined
                    : { gridTemplateColumns: `minmax(0, 1fr) repeat(${colCount}, 98px)` }
                }
                onMouseEnter={() => onHoverAccount(account.id)}
                onMouseLeave={() => {
                  onHoverAccount(null)
                  onOpenRowTipKeyChange((prev) => (prev === rowKey ? null : prev))
                  onSuppressedResetKeyChange((prev) => (prev === rowKey ? null : prev))
                }}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    onOpenRowTipKeyChange((prev) => (prev === rowKey ? null : prev))
                    onSuppressedResetKeyChange((prev) => (prev === rowKey ? null : prev))
                  }
                }}
              >
                {stackedWindows ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      {identity}
                      {statusNode}
                    </div>
                    {hasReading ? (
                      <div className={cn('grid grid-cols-2 gap-x-2.5 gap-y-1 pl-3 pt-1.5', dim)}>
                        {visiblePools.map(({ key, label }) => {
                          const win = account.windows.find((w) => w.key === key)
                          return (
                            <div
                              key={key}
                              className="flex min-w-0 items-center justify-between gap-1"
                            >
                              <span className="truncate text-[11px] text-muted-foreground">
                                {label}
                              </span>
                              {win ? (
                                <AccountWindowBar
                                  usedPercent={win.usedPercent}
                                  display={display}
                                  stale={account.stale}
                                  barFillClassName={dotClass}
                                  barWidthClass="w-[32px]"
                                  pctWidthClass="w-[30px]"
                                  textClass="text-[11px]"
                                />
                              ) : (
                                <span className="text-[11px] text-muted-foreground">—</span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    {identity}
                    {!hasReading ? (
                      <div
                        style={{ gridColumn: '2 / -1' }}
                        className="flex items-center justify-end"
                      >
                        {statusNode}
                      </div>
                    ) : (
                      ringKeys.map((key) => {
                        const win = account.windows.find((w) => w.key === key)
                        return win ? (
                          <div key={key} className={cn('flex items-center justify-end', dim)}>
                            <AccountWindowBar
                              usedPercent={win.usedPercent}
                              display={display}
                              stale={account.stale}
                              barFillClassName={dotClass}
                              barWidthClass="w-[52px]"
                              pctWidthClass="w-[34px]"
                              textClass="text-xs"
                            />
                          </div>
                        ) : (
                          <div
                            key={key}
                            className={cn(
                              'flex items-center justify-end text-xs text-muted-foreground',
                              dim
                            )}
                          >
                            —
                          </div>
                        )
                      })
                    )}
                  </>
                )}
              </div>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              <RowFactsTooltipContent account={account} display={display} now={now} />
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}
