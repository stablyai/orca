import React, { useState } from 'react'
import { SETTINGS_GROUP_CARD_CLASS } from '@/components/settings/section-layout/SettingsGroup'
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
import { ProviderIcon } from './provider-usage-panel'
import { PooledUsageRing } from './PooledUsageRing'
import { pickTightestWindowPool, UsageDetailsWindowSegmentedControl } from './UsageDetailsControls'
import { UsageDetailsCaption, UsageDetailsWindowCell } from './UsageDetailsViewPicker'
import { UsageDetailsAccountTable } from './UsageDetailsAccountTable'
import { UsageDetailsRail, useUsageDetailsRailScrollSpy } from './UsageDetailsRail'
import { hasUsageDetailsChart } from './usage-details-readings-fallback'
import type { UsageDetailsAgentSection, UsageDetailsWindowPool } from './usage-details-model'

type ProviderId = ProviderRateLimits['provider']

function AgentRingsRow({
  section,
  activePool,
  display,
  view,
  readings,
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
  readingsHostId: string
  now: number
  highlightedAccountId: string | null
  onHoverAccount: (accountId: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()

  if (!activePool) {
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
      <div className="w-full">
        <div className="h-4" />
        <div className="flex h-[150px] items-center justify-center">
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="cursor-default">
                <PooledUsageRing
                  pool={null}
                  display={display}
                  size={140}
                  failed={failed}
                  pulse={loading}
                  ariaLabel={`${section.name}: ${tip}`}
                />
              </div>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              {tip}
            </TooltipContent>
          </Tooltip>
        </div>
        <UsageDetailsCaption loading={loading}>{label}</UsageDetailsCaption>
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

function initialSectionOrder(
  sections: readonly UsageDetailsAgentSection[],
  isFullWidth: (section: UsageDetailsAgentSection) => boolean
): ProviderId[] {
  const order: ProviderId[] = []
  let halfRow = false
  for (const section of sections) {
    if (order.includes(section.provider)) {
      continue
    }
    const fullWidth = isFullWidth(section)
    if (fullWidth && halfRow) {
      const nextHalf = sections.find((next) => !isFullWidth(next) && !order.includes(next.provider))
      if (nextHalf) {
        order.push(nextHalf.provider)
      }
    }
    order.push(section.provider)
    halfRow = !fullWidth && !halfRow
  }
  return order
}

/** Presentational body of the Usage details dialog; pure props for easy fixture/test rendering. */
export function UsageDetailsSubContentView({
  sections: liveSections,
  reserveAntigravityAccounts = false,
  display,
  view = 'ring',
  readings = null,
  readingsHostId = LOCAL_USAGE_READINGS_HOST_ID,
  now,
  canSignIn,
  onSignIn,
  onManageAccounts,
  resetActionByProvider
}: {
  sections: readonly UsageDetailsAgentSection[]
  reserveAntigravityAccounts?: boolean
  display: UsagePercentageDisplay
  view?: UsageDetailsView
  readings?: UsageReadingsSnapshot | null
  readingsHostId?: string
  now: number
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
  resetActionByProvider?: Partial<Record<ProviderId, React.ReactNode>>
}): React.JSX.Element {
  const t = useTranslate()
  const reservesAccounts = (section: UsageDetailsAgentSection): boolean =>
    reserveAntigravityAccounts && section.provider === 'antigravity'
  // Why: readings can change which agent is tightest while the dialog is open.
  const [openingOrder] = useState(() =>
    initialSectionOrder(
      liveSections,
      (section) => section.accounts.length > 1 || reservesAccounts(section)
    )
  )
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
    handleManualScrollIntent
  } = useUsageDetailsRailScrollSpy(sections)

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
          onWheel={handleManualScrollIntent}
          onPointerDown={handleManualScrollIntent}
          className="@container min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pt-3 pb-4 scrollbar-sleek [scrollbar-gutter:stable]"
        >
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
            <div className="grid items-start gap-x-4 gap-y-4.5 @min-[760px]:grid-cols-2">
              {sections.map((section) => {
                const multi = section.accounts.length > 1
                const reserveAccounts = reservesAccounts(section)
                const split = multi || reserveAccounts
                const single = !multi ? section.accounts[0] : undefined
                const singleWho = single
                  ? [single.label, single.sub].filter(Boolean).join(' · ')
                  : ''
                const resetAction = resetActionByProvider?.[section.provider] ?? null
                const highlightedId =
                  hovered?.provider === section.provider ? hovered.accountId : null
                const selectedKey = selectedWindowByProvider[section.provider]
                const activePool =
                  section.pools.find((p) => p.key === selectedKey) ??
                  pickTightestWindowPool(section.pools)

                return (
                  <section
                    key={section.provider}
                    ref={(el) => setSectionRef(section.provider, el)}
                    data-usage-details-agent={section.provider}
                    className={cn(
                      'min-w-0 scroll-mt-3 space-y-1.5',
                      split && '@min-[760px]:col-span-2'
                    )}
                  >
                    <div className="flex h-[24px] items-center gap-2 px-1 font-medium">
                      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
                        <ProviderIcon provider={section.provider} />
                      </span>
                      <span className="shrink-0">{section.name}</span>
                      {singleWho ? (
                        <span className="min-w-0 truncate font-normal text-muted-foreground">
                          {singleWho}
                        </span>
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
                      ) : !hasUsageDetailsChart(section) ? (
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                          {section.anyLoading
                            ? t('auto.components.status.bar.UsageDetails.updating', 'Updating…')
                            : t('auto.components.status.bar.UsageDetails.noReading', 'No reading')}
                        </span>
                      ) : null}
                    </div>

                    {hasUsageDetailsChart(section) ? (
                      <div
                        data-usage-details-card={section.provider}
                        className={cn(
                          SETTINGS_GROUP_CARD_CLASS,
                          'overflow-hidden',
                          split && '@min-[760px]:grid @min-[760px]:grid-cols-2 @min-[760px]:gap-x-4'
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
                            ) : (
                              activePool?.label
                            )}
                          </div>
                          <AgentRingsRow
                            section={section}
                            activePool={activePool}
                            display={display}
                            view={view}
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
                        {split ? (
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
                            onHoverAccount={(accountId) =>
                              setHovered(
                                accountId ? { provider: section.provider, accountId } : null
                              )
                            }
                            onOpenRowTipKeyChange={setOpenRowTipKey}
                            onSuppressedResetKeyChange={setSuppressedResetKey}
                          />
                        ) : null}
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
