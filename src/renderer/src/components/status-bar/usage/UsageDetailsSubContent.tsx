import React, { useState } from 'react'
import { SETTINGS_GROUP_CARD_CLASS } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import type { UsageDetailsView } from '#shared/agent-usage/display/usage-details-view'
import {
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '#shared/agent-usage/rate-limits/usage-readings-types'
import { ProviderIcon } from './provider-usage-labels'
import { PooledUsageRing } from './PooledUsageRing'
import { pickTightestWindowPool, UsageDetailsWindowSegmentedControl } from './UsageDetailsControls'
import { UsageDetailsCaption, UsageDetailsWindowCell } from './UsageDetailsViewPicker'
import { UsageDetailsWaitingChart } from './UsageDetailsWaiting'
import { USAGE_WAITING_BAR, UsageWaitingBars } from './UsageRosterSkeleton'
import { useHeldHeight } from './use-held-height'
import { useOpeningUsageWindows } from './use-opening-usage-windows'
import { UsageDetailsAccountTable } from './UsageDetailsAccountTable'
import { UsageDetailsRail, useUsageDetailsRailScrollSpy } from './UsageDetailsRail'
import { hasUsageDetailsChart } from './usage-details-readings-fallback'
import { getUsageProviderAccountsSectionId } from './usage-provider-settings-target'
import { UsageEmptyChart } from './UsageTrendChart'
import type { UsageDetailsAgentSection, UsageDetailsWindowPool } from './usage-details-model'

type ProviderId = ProviderRateLimits['provider']

function AgentRingsRow({
  section,
  activePool,
  display,
  view,
  readings,
  historyMessage,
  historyPending = false,
  readingsHostId,
  now,
  highlightedAccountId,
  onHoverAccount
}: {
  section: UsageDetailsAgentSection
  activePool: UsageDetailsWindowPool | null
  display: UsagePercentageDisplay
  view: UsageDetailsView
  readings: UsageReadingsSnapshot | null
  historyMessage?: string
  /** The machine's recorded week is on its way. */
  historyPending?: boolean
  readingsHostId: string
  now: number
  highlightedAccountId: string | null
  onHoverAccount: (accountId: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()

  if (section.waiting || (historyPending && (view !== 'ring' || !activePool))) {
    const reading = t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
    return <UsageDetailsWaitingChart view={view} ariaLabel={`${section.name}: ${reading}`} />
  }
  if (!activePool || historyMessage) {
    const loading = !historyMessage && section.anyLoading
    const failed =
      !loading &&
      section.accounts.length > 0 &&
      section.accounts.every((a) => a.status === 'failed')
    const signedOut =
      !loading &&
      section.accounts.length > 0 &&
      section.accounts.every((a) => a.status === 'signedOut')
    const firstError = section.accounts.find((a) => a.errorMessage)?.errorMessage
    const tip =
      historyMessage ??
      (failed
        ? firstError ||
          t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable')
        : loading
          ? t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
          : signedOut
            ? t('auto.components.status.bar.UsageDetails.notSignedIn', 'Not signed in')
            : t(
                'auto.components.status.bar.UsageDetails.notCheckedTooltip',
                'Not checked · updates when the agent runs'
              ))
    const label =
      historyMessage ??
      (loading
        ? t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
        : t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable'))
    return (
      <div className="w-full">
        <div className="h-4" />
        <div className="flex h-[150px] items-center justify-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <div className={cn('cursor-default', view !== 'ring' && 'w-full')}>
                {view === 'ring' ? (
                  <PooledUsageRing
                    pool={null}
                    display={display}
                    size={140}
                    failed={failed}
                    pulse={loading}
                    ariaLabel={`${section.name}: ${tip}`}
                  />
                ) : (
                  <UsageEmptyChart pulse={loading} ariaLabel={`${section.name}: ${tip}`} />
                )}
              </div>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              {tip}
            </TooltipContent>
          </Tooltip>
        </div>
        <UsageDetailsCaption loading={false}>{label}</UsageDetailsCaption>
      </div>
    )
  }

  return (
    <UsageDetailsWindowCell
      key={activePool.key}
      section={section}
      wp={activePool}
      display={display}
      view={view}
      readings={readings}
      readingsHostId={readingsHostId}
      now={now}
      highlightedAccountId={highlightedAccountId}
      onHoverAccount={onHoverAccount}
    />
  )
}

/** Presentational body of the Usage details dialog; pure props for easy fixture/test rendering. */
export function UsageDetailsSubContentView({
  sections: liveSections,
  isWaiting = false,
  machineKey = '',
  reserveAntigravityAccounts = false,
  display,
  view = 'ring',
  readings = null,
  historyMessage,
  historyPending = false,
  readingsHostId = LOCAL_USAGE_READINGS_HOST_ID,
  now,
  canSignIn,
  onSignIn,
  onManageAccounts,
  onOpenAccounts,
  resetActionByProvider
}: {
  sections: readonly UsageDetailsAgentSection[]
  /** Some of the machine's agents are not read yet. */
  isWaiting?: boolean
  machineKey?: string
  reserveAntigravityAccounts?: boolean
  display: UsagePercentageDisplay
  view?: UsageDetailsView
  readings?: UsageReadingsSnapshot | null
  historyMessage?: string
  /** The machine's recorded week is on its way. */
  historyPending?: boolean
  readingsHostId?: string
  now: number
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
  onOpenAccounts?: (provider: ProviderId) => void
  resetActionByProvider?: Partial<Record<ProviderId, React.ReactNode>>
}): React.JSX.Element {
  const t = useTranslate()
  // Why: readings can change which agent is tightest while the dialog is open.
  const [openingOrder] = useState(() => liveSections.map((section) => section.provider))
  const sectionsByProvider = new Map(liveSections.map((section) => [section.provider, section]))
  const sections = openingOrder.flatMap((provider) => {
    const section = sectionsByProvider.get(provider)
    sectionsByProvider.delete(provider)
    return section ? [section] : []
  })
  sections.push(...sectionsByProvider.values())
  const [hovered, setHovered] = useState<{ provider: ProviderId; accountId: string } | null>(null)
  const [openRowTipKey, setOpenRowTipKey] = useState<string | null>(null)
  const [suppressedResetKey, setSuppressedResetKey] = useState<string | null>(null)
  const [selectedWindowByProvider, setSelectedWindowByProvider] = useState<
    Partial<Record<ProviderId, string>>
  >({})
  const {
    showRail,
    activeProvider,
    scrollContainerRef,
    setSectionRef,
    handleRailSelect,
    handleBodyScroll,
    handleBodyScrollEnd,
    handleManualScrollIntent
  } = useUsageDetailsRailScrollSpy(sections)
  const openingWindows = useOpeningUsageWindows(sections, machineKey, historyPending)
  const rowsKey = sections.map((section) => `${section.provider}:${section.accounts.length}`)
  useHeldHeight(scrollContainerRef, isWaiting, [machineKey, ...rowsKey].join())

  return (
    <div className="flex min-h-0 flex-col text-[13px] text-foreground">
      <div className="flex min-h-0 flex-1">
        {showRail ? (
          <UsageDetailsRail
            sections={sections}
            display={display}
            activeProvider={activeProvider}
            onSelect={handleRailSelect}
          />
        ) : null}
        <div
          ref={scrollContainerRef}
          onScroll={handleBodyScroll}
          onScrollEnd={handleBodyScrollEnd}
          onWheel={handleManualScrollIntent}
          onPointerDown={handleManualScrollIntent}
          onKeyDown={handleManualScrollIntent}
          aria-busy={isWaiting}
          className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pt-3 pb-4 scrollbar-sleek [scrollbar-gutter:stable] [interpolate-size:allow-keywords]"
        >
          {sections.length === 0 && isWaiting ? (
            <div className="h-24" />
          ) : sections.length === 0 ? (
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
            <div className="grid items-start gap-y-4.5">
              {sections.map((section) => {
                const reserveAccounts =
                  reserveAntigravityAccounts && section.provider === 'antigravity'
                const resetAction = resetActionByProvider?.[section.provider] ?? null
                const highlightedId =
                  hovered?.provider === section.provider ? hovered.accountId : null
                const selectedKey = selectedWindowByProvider[section.provider]
                const activePool =
                  section.pools.find((p) => p.key === selectedKey) ??
                  section.pools.find((p) => p.key === openingWindows[section.provider]) ??
                  pickTightestWindowPool(section.pools)

                return (
                  <section
                    key={section.provider}
                    ref={(el) => setSectionRef(section.provider, el)}
                    data-usage-details-agent={section.provider}
                    className="min-w-0 scroll-mt-3 space-y-1.5"
                  >
                    <div className="flex h-[24px] items-center gap-2 px-1 font-medium">
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
                        <ProviderIcon provider={section.provider} />
                      </span>
                      <span className="shrink-0">{section.name}</span>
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
                      ) : section.waiting === 'line' ? (
                        <UsageWaitingBars className="ml-auto">
                          <span className={cn(USAGE_WAITING_BAR, 'h-2.5 w-20')} />
                        </UsageWaitingBars>
                      ) : !hasUsageDetailsChart(section) ? (
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                          {section.anyLoading
                            ? t(
                                'auto.components.status.bar.UsageDetails.readingUsage',
                                'Reading usage…'
                              )
                            : t(
                                'auto.components.status.bar.UsageRosterPanel.usageUnavailable',
                                'Usage unavailable'
                              )}
                        </span>
                      ) : null}
                    </div>

                    {hasUsageDetailsChart(section) ? (
                      <div
                        data-usage-details-card={section.provider}
                        className={cn(
                          SETTINGS_GROUP_CARD_CLASS,
                          'overflow-hidden @min-[760px]:grid @min-[760px]:grid-cols-2 @min-[760px]:gap-x-4'
                        )}
                      >
                        <div className="flex min-w-0 flex-col items-center px-3 pt-2.5 pb-3">
                          <div className="flex h-[26px] max-w-full items-center justify-center text-xs font-medium">
                            {section.pools.length > 1 && activePool ? (
                              <UsageDetailsWindowSegmentedControl
                                provider={section.provider}
                                agentName={section.name}
                                pools={section.pools}
                                selectedKey={activePool.key}
                                onSelect={(key) =>
                                  setSelectedWindowByProvider((prev) => ({
                                    ...prev,
                                    [section.provider]: key
                                  }))
                                }
                              />
                            ) : activePool && view === 'trend' ? (
                              t(
                                'auto.components.status.bar.UsageDetails.lastSevenDays',
                                'Last 7 days'
                              )
                            ) : (
                              activePool?.label
                            )}
                          </div>
                          <AgentRingsRow
                            section={section}
                            activePool={activePool}
                            display={display}
                            view={view}
                            historyMessage={view === 'ring' ? undefined : historyMessage}
                            historyPending={historyPending}
                            readings={readings}
                            readingsHostId={readingsHostId}
                            now={now}
                            highlightedAccountId={highlightedId}
                            onHoverAccount={(accountId) =>
                              setHovered(
                                accountId ? { provider: section.provider, accountId } : null
                              )
                            }
                          />
                        </div>
                        <UsageDetailsAccountTable
                          section={section}
                          reserveSpace={reserveAccounts}
                          selectedWindowKey={activePool?.key}
                          display={display}
                          now={now}
                          highlightedAccountId={highlightedId}
                          openRowTipKey={openRowTipKey}
                          suppressedResetKey={suppressedResetKey}
                          resetAction={resetAction}
                          canSignIn={canSignIn(section.provider)}
                          onSignIn={() => onSignIn(section.provider)}
                          onOpenAccounts={
                            onOpenAccounts && getUsageProviderAccountsSectionId(section.provider)
                              ? () => onOpenAccounts(section.provider)
                              : undefined
                          }
                          onHoverAccount={(accountId) =>
                            setHovered(accountId ? { provider: section.provider, accountId } : null)
                          }
                          onOpenRowTipKeyChange={setOpenRowTipKey}
                          onSuppressedResetKeyChange={setSuppressedResetKey}
                        />
                      </div>
                    ) : null}
                  </section>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
