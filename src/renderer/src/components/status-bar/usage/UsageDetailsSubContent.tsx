import React, { useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { UsageDetailsView } from '../../../../../shared/agent-usage/display/usage-details-view'
import {
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { formatTimeAgo, ProviderIcon } from './provider-usage-panel'
import { PooledUsageRing } from './PooledUsageRing'
import { UsageDetailsViewPicker, UsageDetailsWindowCell } from './UsageDetailsViewPicker'
import { USAGE_ACCOUNT_CHART_DOT } from './usage-trend-series'
import type { UsageDetailsAgentSection } from './usage-details-model'
import { AccountTableWindowCells, RowFactsTooltipContent } from './UsageDetailsRow'

type ProviderId = ProviderRateLimits['provider']

function AgentRingsRow({
  section,
  display,
  view,
  readings,
  readingsHostId,
  now,
  highlightedAccountId,
  onHoverAccount
}: {
  section: UsageDetailsAgentSection
  display: UsagePercentageDisplay
  view: UsageDetailsView
  readings: UsageReadingsSnapshot | null
  readingsHostId: string
  now: number
  highlightedAccountId: string | null
  onHoverAccount: (accountId: string | null) => void
}): React.JSX.Element {
  const t = useTranslate()

  if (section.pools.length === 0) {
    const loading = section.anyLoading
    const failed =
      !loading &&
      section.accounts.length > 0 &&
      section.accounts.every((a) => a.status === 'failed')
    const signedOut =
      !loading &&
      section.accounts.length > 0 &&
      section.accounts.every((a) => a.status === 'signedOut')
    const firstError = section.accounts.find((a) => a.errorMessage)?.errorMessage
    const tip = failed
      ? firstError || t('auto.components.status.bar.UsageDetails.noReading', 'No reading')
      : loading
        ? t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
        : signedOut
          ? t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')
          : t(
              'auto.components.status.bar.UsageDetails.notCheckedTooltip',
              'Not checked · updates when the agent runs'
            )
    const label = failed
      ? t('auto.components.status.bar.UsageDetails.noReading', 'No reading')
      : signedOut
        ? t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')
        : t('auto.components.status.bar.UsageRosterPanel.notChecked', 'Not checked')
    return (
      <div className="flex flex-wrap justify-center gap-x-6 gap-y-2.5 pb-2 pt-2.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex cursor-default flex-col items-center gap-1.5">
              <PooledUsageRing
                pool={null}
                display={display}
                size={120}
                failed={failed}
                pulse={loading}
                ariaLabel={`${section.name}: ${tip}`}
              />
              <span className="flex flex-col gap-0.5 whitespace-nowrap text-xs text-muted-foreground">
                {loading ? (
                  <span className="inline-block h-[9px] w-[92px] animate-pulse rounded bg-foreground/10 motion-reduce:animate-none" />
                ) : (
                  label
                )}
              </span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={8}>
            {tip}
          </TooltipContent>
        </Tooltip>
      </div>
    )
  }

  return (
    <div className="flex w-full flex-wrap justify-center gap-x-4 gap-y-3 pb-2 pt-2.5">
      {section.pools.map((wp) => (
        <UsageDetailsWindowCell
          key={wp.key}
          section={section}
          wp={wp}
          display={display}
          view={view}
          readings={readings}
          readingsHostId={readingsHostId}
          now={now}
          highlightedAccountId={highlightedAccountId}
          onHoverAccount={onHoverAccount}
        />
      ))}
    </div>
  )
}

/** Presentational body of the Usage details popover; pure props for easy fixture/test rendering. */
export function UsageDetailsSubContentView({
  sections,
  display,
  view = 'ring',
  onViewChange,
  readings = null,
  readingsHostId = LOCAL_USAGE_READINGS_HOST_ID,
  now,
  oldestUpdatedAt,
  canSignIn,
  onSignIn,
  onManageAccounts,
  resetActionByProvider
}: {
  sections: readonly UsageDetailsAgentSection[]
  display: UsagePercentageDisplay
  view?: UsageDetailsView
  onViewChange?: (view: UsageDetailsView) => void
  readings?: UsageReadingsSnapshot | null
  readingsHostId?: string
  now: number
  oldestUpdatedAt: number | null
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
  resetActionByProvider?: Partial<Record<ProviderId, React.ReactNode>>
}): React.JSX.Element {
  const t = useTranslate()
  const [hovered, setHovered] = useState<{ provider: ProviderId; accountId: string } | null>(null)
  const [openRowTipKey, setOpenRowTipKey] = useState<string | null>(null)
  const [suppressedResetKey, setSuppressedResetKey] = useState<string | null>(null)

  return (
    <div
      className="flex min-h-0 flex-1 flex-col text-[13px] text-foreground"
      onKeyDown={(event) => {
        if (event.key === 'Tab') {
          event.stopPropagation()
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-2 px-3.5 pb-1 pt-3">
        <h3 className="text-[13px] font-semibold text-foreground">
          {t('auto.components.status.bar.UsageDetails.title', 'Usage details')}
        </h3>
        <div className="ml-auto flex items-center gap-2">
          {sections.length > 0 && oldestUpdatedAt !== null ? (
            <span className="text-[11px] text-muted-foreground">
              {t('auto.components.status.bar.UsageDetails.updatedAgo', 'Updated {{time}}', {
                time: formatTimeAgo(oldestUpdatedAt, t)
              })}
            </span>
          ) : null}
          {sections.length > 0 && onViewChange ? (
            <UsageDetailsViewPicker view={view} onViewChange={onViewChange} />
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 pb-2 scrollbar-sleek">
        {sections.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 py-7 text-center text-muted-foreground">
            <span>
              {t(
                'auto.components.status.bar.UsageDetails.emptyState',
                'No agent reports usage yet.'
              )}
            </span>
            <Button type="button" variant="outline" size="xs" onClick={onManageAccounts}>
              {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
            </Button>
          </div>
        ) : (
          sections.map((section, index) => {
            const multi = section.accounts.length > 1
            const single = !multi ? section.accounts[0] : undefined
            const singleWho = single ? [single.label, single.sub].filter(Boolean).join(' · ') : ''
            const resetAction = resetActionByProvider?.[section.provider] ?? null
            const highlightedId = hovered?.provider === section.provider ? hovered.accountId : null
            const ringKeys = section.pools.map((p) => p.key)

            return (
              <div
                key={section.provider}
                data-usage-details-agent={section.provider}
                className={cn('pb-2.5 pt-3', index > 0 && 'border-t border-border/70')}
              >
                <div className="flex h-[22px] items-center gap-2 font-medium">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
                    <ProviderIcon provider={section.provider} />
                  </span>
                  <span>{section.name}</span>
                  {singleWho ? (
                    <span className="truncate font-normal text-muted-foreground">{singleWho}</span>
                  ) : null}
                  {!multi && resetAction ? (
                    <span className="ml-auto shrink-0">{resetAction}</span>
                  ) : null}
                  {section.balanceLabel ? (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <span className="ml-auto shrink-0 text-xs font-medium tabular-nums">
                          {t(
                            'auto.components.status.bar.UsageDetails.balanceSuffix',
                            '{{amount}} balance',
                            {
                              amount: section.balanceLabel
                            }
                          )}
                        </span>
                      </TooltipTrigger>
                      <TooltipContent side="right" sideOffset={8}>
                        {t(
                          'auto.components.status.bar.UsageDetails.prepaidTooltip',
                          'Prepaid balance · no limit window'
                        )}
                      </TooltipContent>
                    </Tooltip>
                  ) : null}
                </div>

                {section.balanceLabel ? null : (
                  <>
                    <AgentRingsRow
                      section={section}
                      display={display}
                      view={view}
                      readings={readings}
                      readingsHostId={readingsHostId}
                      now={now}
                      highlightedAccountId={highlightedId}
                      onHoverAccount={(accountId) =>
                        setHovered(accountId ? { provider: section.provider, accountId } : null)
                      }
                    />
                    {multi ? (
                      <div
                        data-usage-account-table={section.provider}
                        className="mx-auto mt-1 w-full overflow-x-auto rounded-lg border border-border/80 bg-background/25"
                      >
                        {section.pools.length > 1 ? (
                          <div
                            className="grid items-center gap-x-2 border-b border-border/70 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground"
                            style={{
                              gridTemplateColumns: `minmax(110px, 1fr) repeat(${section.pools.length}, ${section.pools.length >= 3 ? '86px' : '98px'})`
                            }}
                          >
                            <span />
                            {section.pools.map((wp) => (
                              <span key={wp.key} className="text-right">
                                {wp.label}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        {section.accounts.map((account, accountIdx) => {
                          const rowKey = `${section.provider}:${account.id}`
                          const dotClass =
                            USAGE_ACCOUNT_CHART_DOT[accountIdx % USAGE_ACCOUNT_CHART_DOT.length]
                          const hasReading = account.status === 'ok' && account.windows.length > 0
                          const colCount = Math.max(1, section.pools.length)
                          const colW = colCount >= 3 ? '86px' : '98px'
                          return (
                            <Tooltip
                              key={account.id}
                              open={openRowTipKey === rowKey && suppressedResetKey !== rowKey}
                              onOpenChange={(next) =>
                                setOpenRowTipKey((prev) =>
                                  next ? rowKey : prev === rowKey ? null : prev
                                )
                              }
                            >
                              <TooltipTrigger asChild>
                                <div
                                  data-usage-details-row={rowKey}
                                  className={cn(
                                    'grid min-h-[38px] items-center gap-x-2 px-2.5 py-1.5 hover:bg-accent/60',
                                    accountIdx > 0 && 'border-t border-border/60',
                                    highlightedId === account.id && 'bg-accent/60'
                                  )}
                                  style={{
                                    gridTemplateColumns: `minmax(110px, 1fr) repeat(${colCount}, ${colW})`
                                  }}
                                  onMouseEnter={() =>
                                    setHovered({
                                      provider: section.provider,
                                      accountId: account.id
                                    })
                                  }
                                  onMouseLeave={() => {
                                    setHovered((prev) =>
                                      prev?.provider === section.provider &&
                                      prev.accountId === account.id
                                        ? null
                                        : prev
                                    )
                                    setOpenRowTipKey((prev) => (prev === rowKey ? null : prev))
                                    setSuppressedResetKey((prev) => (prev === rowKey ? null : prev))
                                  }}
                                  onBlur={(event) => {
                                    if (!event.currentTarget.contains(event.relatedTarget)) {
                                      setOpenRowTipKey((prev) => (prev === rowKey ? null : prev))
                                      setSuppressedResetKey((prev) =>
                                        prev === rowKey ? null : prev
                                      )
                                    }
                                  }}
                                >
                                  <div className="flex min-w-0 items-center gap-2">
                                    <span
                                      aria-hidden
                                      data-usage-account-dot={account.id}
                                      className={cn(
                                        'size-2 shrink-0 rounded-[2px]',
                                        hasReading
                                          ? dotClass
                                          : 'border border-muted-foreground/50 bg-transparent'
                                      )}
                                    />
                                    <span className="flex min-w-0 flex-1 flex-col">
                                      <span className="flex min-w-0 items-center gap-1">
                                        <span className="truncate">{account.label}</span>
                                        {account.active ? (
                                          <Check
                                            aria-hidden
                                            className="size-3 shrink-0 text-muted-foreground"
                                          />
                                        ) : null}
                                      </span>
                                      {account.sub ? (
                                        <span className="break-words text-[10px] leading-tight text-muted-foreground">
                                          {account.sub}
                                        </span>
                                      ) : null}
                                    </span>
                                    {account.active && resetAction ? (
                                      <span
                                        className="shrink-0"
                                        onMouseEnter={() => setSuppressedResetKey(rowKey)}
                                        onMouseLeave={() =>
                                          setSuppressedResetKey((prev) =>
                                            prev === rowKey ? null : prev
                                          )
                                        }
                                        onFocus={() => setSuppressedResetKey(rowKey)}
                                        onBlur={() =>
                                          setSuppressedResetKey((prev) =>
                                            prev === rowKey ? null : prev
                                          )
                                        }
                                      >
                                        {resetAction}
                                      </span>
                                    ) : null}
                                  </div>
                                  <AccountTableWindowCells
                                    account={account}
                                    ringKeys={ringKeys}
                                    display={display}
                                    canSignIn={canSignIn(section.provider)}
                                    onSignIn={() => onSignIn(section.provider)}
                                  />
                                </div>
                              </TooltipTrigger>
                              <TooltipContent side="right" sideOffset={8}>
                                <RowFactsTooltipContent
                                  account={account}
                                  display={display}
                                  now={now}
                                />
                              </TooltipContent>
                            </Tooltip>
                          )
                        })}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
