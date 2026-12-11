import React, { useState } from 'react'
import { SETTINGS_GROUP_CARD_CLASS } from '@/components/settings/section-layout/SettingsGroup'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  resolveAgentUsageDetailsView,
  type UsageDetailsView,
  type UsageDetailsViewByAgent
} from '../../../../../shared/agent-usage/display/usage-details-view'
import {
  LOCAL_USAGE_READINGS_HOST_ID,
  type UsageReadingsSnapshot
} from '../../../../../shared/agent-usage/rate-limits/usage-readings-types'
import { formatTimeAgo, ProviderIcon } from './provider-usage-panel'
import { PooledUsageRing } from './PooledUsageRing'
import {
  pickTightestWindowPool,
  UsageDetailsAgentViewToggle,
  UsageDetailsWindowSegmentedControl
} from './UsageDetailsControls'
import { UsageDetailsWindowCell } from './UsageDetailsViewPicker'
import { UsageDetailsAccountTable } from './UsageDetailsAccountTable'
import { UsageDetailsRail, useUsageDetailsRailScrollSpy } from './UsageDetailsRail'
import { UsageEmptyChart } from './UsageTrendChart'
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
            <div
              className={cn(
                'flex cursor-default flex-col items-center gap-1.5',
                view !== 'ring' && 'w-full'
              )}
            >
              {view === 'ring' ? (
                <PooledUsageRing
                  pool={null}
                  display={display}
                  size={120}
                  failed={failed}
                  pulse={loading}
                  ariaLabel={`${section.name}: ${tip}`}
                />
              ) : (
                <UsageEmptyChart wide pulse={loading} ariaLabel={`${section.name}: ${tip}`} />
              )}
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

  if (!activePool) {
    return null
  }

  return (
    <div className="flex w-full justify-center pb-2 pt-2.5">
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
        singleChart
        hideWindowLabel={section.pools.length > 1}
      />
    </div>
  )
}

/** Presentational body of the Usage details popover; pure props for easy fixture/test rendering. */
export function UsageDetailsSubContentView({
  sections,
  display,
  view = 'ring',
  viewByAgent,
  onAgentViewChange,
  readings = null,
  readingsHostId = LOCAL_USAGE_READINGS_HOST_ID,
  now,
  oldestUpdatedAt,
  isUpdating = false,
  canSignIn,
  onSignIn,
  onManageAccounts,
  resetActionByProvider
}: {
  sections: readonly UsageDetailsAgentSection[]
  display: UsagePercentageDisplay
  view?: UsageDetailsView
  viewByAgent?: UsageDetailsViewByAgent
  onAgentViewChange?: (provider: ProviderId, view: UsageDetailsView) => void
  readings?: UsageReadingsSnapshot | null
  readingsHostId?: string
  now: number
  oldestUpdatedAt: number | null
  isUpdating?: boolean
  canSignIn: (provider: ProviderId) => boolean
  onSignIn: (provider: ProviderId) => void
  onManageAccounts: () => void
  resetActionByProvider?: Partial<Record<ProviderId, React.ReactNode>>
}): React.JSX.Element {
  const t = useTranslate()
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
          {isUpdating ? (
            <span data-usage-details-updating className="text-[11px] text-muted-foreground">
              {t('auto.components.status.bar.UsageDetails.updating', 'Updating…')}
            </span>
          ) : sections.length > 0 && oldestUpdatedAt !== null ? (
            <span className="text-[11px] text-muted-foreground">
              {t('auto.components.status.bar.UsageDetails.updatedAgo', 'Updated {{time}}', {
                time: formatTimeAgo(oldestUpdatedAt, t)
              })}
            </span>
          ) : null}
        </div>
      </div>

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
          className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3.5 pb-3 pt-2 scrollbar-sleek"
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
            <div className="space-y-4.5">
              {sections.map((section) => {
                const multi = section.accounts.length > 1
                const single = !multi ? section.accounts[0] : undefined
                const singleWho = single
                  ? [single.label, single.sub].filter(Boolean).join(' · ')
                  : ''
                const resetAction = resetActionByProvider?.[section.provider] ?? null
                const highlightedId =
                  hovered?.provider === section.provider ? hovered.accountId : null
                const agentView = resolveAgentUsageDetailsView(section.provider, viewByAgent, view)
                const hasChartData =
                  !section.balanceLabel && section.pools.some((p) => p.pool !== null)
                const showViewToggle = hasChartData && Boolean(onAgentViewChange)
                const selectedKey = selectedWindowByProvider[section.provider]
                const activePool =
                  section.pools.length > 0
                    ? (section.pools.find((p) => p.key === selectedKey) ??
                      pickTightestWindowPool(section.pools))
                    : null

                return (
                  <section
                    key={section.provider}
                    ref={(el) => setSectionRef(section.provider, el)}
                    data-usage-details-agent={section.provider}
                    className="scroll-mt-2 space-y-1.5"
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
                        <span className={cn('shrink-0', !showViewToggle && 'ml-auto')}>
                          {resetAction}
                        </span>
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
                      ) : showViewToggle && onAgentViewChange ? (
                        <span className="ml-auto shrink-0">
                          <UsageDetailsAgentViewToggle
                            provider={section.provider}
                            agentName={section.name}
                            view={agentView}
                            onViewChange={(next) => onAgentViewChange(section.provider, next)}
                          />
                        </span>
                      ) : null}
                    </div>

                    {section.balanceLabel ? null : (
                      <div
                        data-usage-details-card={section.provider}
                        className={cn(
                          SETTINGS_GROUP_CARD_CLASS,
                          'px-3 pt-1',
                          multi ? 'pb-0' : 'pb-2'
                        )}
                      >
                        {section.pools.length > 1 && activePool ? (
                          <div className="flex justify-center pt-2.5">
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
                          </div>
                        ) : null}
                        <AgentRingsRow
                          section={section}
                          activePool={activePool}
                          display={display}
                          view={agentView}
                          readings={readings}
                          readingsHostId={readingsHostId}
                          now={now}
                          highlightedAccountId={highlightedId}
                          onHoverAccount={(accountId) =>
                            setHovered(accountId ? { provider: section.provider, accountId } : null)
                          }
                        />
                        {multi ? (
                          <UsageDetailsAccountTable
                            section={section}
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
                    )}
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
