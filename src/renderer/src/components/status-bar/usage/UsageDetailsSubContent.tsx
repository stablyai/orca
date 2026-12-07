import React, { useState } from 'react'
import { Check } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatTimeAgo, ProviderIcon } from './provider-usage-panel'
import { PooledUsageRing } from './PooledUsageRing'
import {
  formatRunOutTimestamp,
  type UsageDetailsAgentSection,
  type UsageDetailsWindowPool
} from './usage-details-model'
import { AccountRowBars, RowFactsTooltipContent } from './UsageDetailsRow'

type ProviderId = ProviderRateLimits['provider']

function RunOutCaption({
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
      <span className="text-yellow-600 dark:text-yellow-500">
        {t('auto.components.status.bar.UsageDetails.runsOut', 'Runs out {{when}}', {
          when: formatRunOutTimestamp(estimate.at, now, intlLocale)
        })}
      </span>
    )
  }
  if (estimate.kind === 'limit') {
    return (
      <>
        <span className="text-red-500">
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

function AgentRingsRow({
  section,
  display,
  now,
  highlightedAccountId
}: {
  section: UsageDetailsAgentSection
  display: UsagePercentageDisplay
  now: number
  highlightedAccountId: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const multi = section.accounts.length > 1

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
      <div className="flex flex-wrap gap-x-[22px] gap-y-2.5 pb-1.5 pl-7 pt-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex cursor-default items-center gap-2.5">
              <PooledUsageRing
                pool={null}
                display={display}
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
    <div className="flex flex-wrap gap-x-[22px] gap-y-2.5 pb-1.5 pl-7 pt-2">
      {section.pools.map((wp) => {
        const partial =
          multi && !section.anyLoading && wp.pool !== null && wp.pool.count < wp.totalAccounts
        const pacePct =
          wp.pool && wp.pool.meanElapsedShare !== null
            ? Math.round(
                (display === 'remaining'
                  ? 1 - wp.pool.meanElapsedShare
                  : wp.pool.meanElapsedShare) * 100
              )
            : null
        const ringTip =
          wp.pool === null
            ? t('auto.components.status.bar.UsageDetails.noReading', 'No reading')
            : pacePct === null
              ? null
              : display === 'remaining'
                ? t(
                    'auto.components.status.bar.UsageDetails.evenPaceLeft',
                    'Even pace: {{percent}}% left by now',
                    { percent: pacePct }
                  )
                : t(
                    'auto.components.status.bar.UsageDetails.evenPaceUsed',
                    'Even pace: {{percent}}% used by now',
                    { percent: pacePct }
                  )
        const ringNode = (
          <div className="flex cursor-default items-center gap-2.5">
            <PooledUsageRing
              pool={wp.pool}
              display={display}
              pulse={section.anyLoading && !wp.pool}
              highlightedAccountId={highlightedAccountId}
              ariaLabel={`${section.name} ${wp.label}`}
            />
            <span className="flex flex-col gap-0.5 whitespace-nowrap text-xs">
              <span className="font-medium text-foreground">
                {wp.label}
                {partial && wp.pool ? (
                  <span className="font-normal text-muted-foreground">
                    {' · '}
                    {t(
                      'auto.components.status.bar.UsageDetails.partialAccounts',
                      '{{count}} of {{total}}',
                      { count: wp.pool.count, total: wp.totalAccounts }
                    )}
                  </span>
                ) : null}
              </span>
              <RunOutCaption wp={wp} anyLoading={section.anyLoading} now={now} />
            </span>
          </div>
        )
        return ringTip === null ? (
          <React.Fragment key={wp.label}>{ringNode}</React.Fragment>
        ) : (
          <Tooltip key={wp.label}>
            <TooltipTrigger asChild>{ringNode}</TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              {ringTip}
            </TooltipContent>
          </Tooltip>
        )
      })}
    </div>
  )
}

/** Presentational body of the Usage details popover; pure props for easy fixture/test rendering. */
export function UsageDetailsSubContentView({
  sections,
  display,
  now,
  oldestUpdatedAt,
  canSignIn,
  onSignIn,
  onManageAccounts,
  resetActionByProvider
}: {
  sections: readonly UsageDetailsAgentSection[]
  display: UsagePercentageDisplay
  now: number
  oldestUpdatedAt: number | null
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
  resetActionByProvider?: Partial<Record<ProviderId, React.ReactNode>>
}): React.JSX.Element {
  const t = useTranslate()
  const [hovered, setHovered] = useState<{ provider: ProviderId; accountId: string } | null>(null)
  const [suppressedResetKey, setSuppressedResetKey] = useState<string | null>(null)

  return (
    <div className="flex min-h-0 flex-1 flex-col text-[13px] text-foreground">
      <div className="flex shrink-0 items-center px-3.5 pb-1 pt-3">
        <h3 className="text-[13px] font-semibold text-foreground">
          {t('auto.components.status.bar.UsageRosterPanel.usageDetails', 'Usage details')}
        </h3>
        {sections.length > 0 && oldestUpdatedAt !== null ? (
          <span className="ml-auto text-[11px] text-muted-foreground">
            {t('auto.components.status.bar.UsageDetails.updatedAgo', 'Updated {{time}}', {
              time: formatTimeAgo(oldestUpdatedAt, t)
            })}
          </span>
        ) : null}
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
            const ringLabels = section.pools.map((p) => p.label)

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
                      now={now}
                      highlightedAccountId={highlightedId}
                    />
                    {multi ? (
                      <div className="max-w-[460px]">
                        {section.accounts.map((account) => {
                          const rowKey = `${section.provider}:${account.id}`
                          return (
                            <Tooltip
                              key={account.id}
                              open={suppressedResetKey === rowKey ? false : undefined}
                            >
                              <TooltipTrigger asChild>
                                <div
                                  data-usage-details-row={rowKey}
                                  className="ml-[22px] flex min-h-[34px] items-center gap-2 rounded-md py-1 pl-1 pr-1.5 hover:bg-accent/60"
                                  onMouseEnter={() =>
                                    setHovered({
                                      provider: section.provider,
                                      accountId: account.id
                                    })
                                  }
                                  onMouseLeave={() =>
                                    setHovered((prev) =>
                                      prev?.provider === section.provider &&
                                      prev.accountId === account.id
                                        ? null
                                        : prev
                                    )
                                  }
                                >
                                  <span className="flex w-3.5 shrink-0 justify-center">
                                    {account.active ? <Check className="size-3.5" /> : null}
                                  </span>
                                  <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate">{account.label}</span>
                                    {account.sub ? (
                                      <span className="truncate text-[10px] text-muted-foreground">
                                        {account.sub}
                                      </span>
                                    ) : null}
                                  </span>
                                  {account.active && resetAction ? (
                                    <span
                                      className="mr-1 shrink-0"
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
                                  <AccountRowBars
                                    account={account}
                                    ringLabels={ringLabels}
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
