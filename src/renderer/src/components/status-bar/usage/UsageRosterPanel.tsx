import React from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { SettingsSegmentedControl } from '@/components/settings/form-controls/SettingsFormControls'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { ProviderIcon } from './provider-usage-panel'
import { UsageRefreshRowAction } from './UsageRefreshButton'
import { UsageRowGroup, createUsageRowParts, type UsageRowParts } from './UsageRowGroup'
import { UsageProviderRefreshContext } from './ProviderDetailsMenu'
import { needsUsageRefresh } from './usage-row-actions'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { createPoolGroupLabelIndex } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { formatPlanLabel } from './usage-roster-formatting'
import { getUsageRosterRowState, type UsageRosterRowState } from './usage-roster-row-state'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { shortUsageLabel, sortUsageRosterProviders, usedSections } from './usage-headline-sections'
import { soonestResetLabel } from './usage-reset-caption'
import { formatScopedUsageTitle } from './usage-percentage-label'
import { UsageDisplayToggle } from './usage-meter'
import { DetailMetric } from './usage-roster-metrics'
import { PrepaidBalanceRosterSummary } from './PrepaidBalanceDetails'
import { UsageRosterRowSummary, urgentScopedFlagSection } from './UsageRosterRowSummary'
import { UsageRosterRowStatus } from './UsageRosterRowStatus'
import { usageRowActionReserve } from './usage-row-action-reserve'

type ProviderId = ProviderRateLimits['provider']

export function UsageRow({
  p,
  display,
  state,
  showSignInAction,
  now,
  mode = 'verbose',
  noteId,
  isRefreshing = false,
  reservedActions = 0
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  noteId?: string
  state: UsageRosterRowState
  showSignInAction: boolean
  now: number
  mode?: StatusBarUsageMode
  isRefreshing?: boolean
  /** How many sibling action items sit on this row's first line (see UsageRowGroup). */
  reservedActions?: number
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const sections = usedSections(p, t)
  const hasUsage = sections.length > 0 || Boolean(p.prepaidBalance)
  const name = getProviderDisplayName(p.provider)
  const plan = formatPlanLabel(p.planType, p.provider)
  // Why: Detailed lists every window below, so a top-right summary would repeat one of them.
  const showDetails = hasUsage && mode === 'verbose'
  const soonestReset = showDetails ? soonestResetLabel(sections, now, intlLocale, t) : null
  const poolContext = showDetails
    ? {
        poolLabels: createPoolGroupLabelIndex(p.buckets ?? []),
        bucketNames: p.buckets?.length ? new Set(p.buckets.map((bucket) => bucket.name)) : undefined
      }
    : undefined
  const pulseClass = isRefreshing ? 'animate-pulse motion-reduce:animate-none' : undefined
  const compactSummary = hasUsage && !showDetails
  // Why wide: a fixed chip or an urgent scoped flag needs more than the one-line budget.
  const stackWide =
    (!hasUsage && (showSignInAction || p.provider === 'antigravity')) ||
    (compactSummary && urgentScopedFlagSection(p, t) !== null)
  const reserve = usageRowActionReserve(reservedActions, stackWide ? 'wide' : 'budget')

  return (
    <div data-usage-mode={mode} className="flex min-w-0 flex-1 flex-col gap-1">
      <div
        data-usage-row-line=""
        className={cn(
          'flex items-center gap-2.5',
          reserve.padding,
          // Why: below the one-line budget the summary or status moves under the name, on its text rail.
          (compactSummary || !hasUsage) && reserve.stackSummary
        )}
      >
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
          <ProviderIcon provider={p.provider} />
        </span>
        <span
          className={cn(
            'shrink truncate text-[13px] font-medium text-foreground',
            // Why: a floor only where the summary is pushed right; elsewhere it would gap a short name.
            compactSummary ? 'min-w-14' : 'min-w-0'
          )}
        >
          {name}
          {plan ? <span className="font-normal text-muted-foreground"> · {plan}</span> : null}
        </span>
        {!hasUsage ? (
          <UsageRosterRowStatus
            p={p}
            state={state}
            noteId={noteId}
            showSignInAction={showSignInAction}
            pulseClass={pulseClass}
            className={reserve.stackedSummary}
          />
        ) : showDetails ? (
          <>
            {soonestReset ? (
              <span
                data-usage-reset
                title={soonestReset}
                // Why shrink-[4]: a long localized caption yields well before the name does.
                className={cn(
                  'min-w-0 shrink-[4] truncate text-[11px] text-muted-foreground @max-[340px]:hidden',
                  pulseClass
                )}
              >
                {soonestReset}
              </span>
            ) : null}
          </>
        ) : (
          <UsageRosterRowSummary
            p={p}
            display={display}
            now={now}
            className={cn(pulseClass, reserve.stackedSummary)}
          />
        )}
      </div>
      {state.detail ? (
        <span className="pl-[30px] text-[11px] break-words text-muted-foreground">
          {state.detail}
        </span>
      ) : null}
      {showDetails && sections.length > 0 ? (
        <div className={cn('flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-[30px]', pulseClass)}>
          {sections.map((section) => {
            const label = shortUsageLabel(p, section, false, t, poolContext)
            return (
              <DetailMetric
                key={section.label}
                section={section}
                label={label}
                display={display}
                title={formatScopedUsageTitle(p, { ...section, label }, display, t)}
              />
            )
          })}
        </div>
      ) : showDetails && p.prepaidBalance ? (
        <div className={pulseClass}>
          <PrepaidBalanceRosterSummary balance={p.prepaidBalance} />
        </div>
      ) : null}
    </div>
  )
}

/** Render one usage row per provider; hosts can wrap rows with account controls or detail menus. */
export function UsageRosterPanel({
  providers,
  display,
  statusBarUsageMode,
  onStatusBarUsageModeChange,
  isRefreshing,
  onRefresh,
  isProviderRefreshing,
  onRefreshProvider,
  onOpenProvider,
  onSignIn,
  canSignIn,
  onManageAccounts,
  onUsageDetails,
  actionsAvailable = true,
  renderRow
}: {
  providers: ProviderRateLimits[]
  display: UsagePercentageDisplay
  statusBarUsageMode: StatusBarUsageMode
  onStatusBarUsageModeChange: (mode: StatusBarUsageMode) => void
  isRefreshing: boolean
  onRefresh: () => void
  isProviderRefreshing?: (provider: ProviderId) => boolean
  onRefreshProvider?: (provider: ProviderId) => void
  onOpenProvider: (provider: ProviderId) => void
  onSignIn: (provider: ProviderId) => void
  canSignIn: (provider: ProviderId) => boolean
  onManageAccounts: () => void
  actionsAvailable?: boolean
  onUsageDetails: () => void
  /** Return null to use the default row instead of a host-supplied detail/account wrapper. The
   *  row's content and actions arrive as one value so a wrapper cannot drop the actions. */
  renderRow?: (p: ProviderRateLimits, row: UsageRowParts) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const panelId = React.useId()
  // Why: one boundary-scheduled clock keeps every open row current without per-provider timers.
  const now = useResetCountdownClock(
    providers.flatMap((provider) =>
      getUsageWindowSections(provider).flatMap((section) =>
        section.window ? [section.window.resetsAt] : []
      )
    )
  )
  // Why primary-only: a spent Fable/MCP window must not push a healthy provider to the top.
  const sorted = sortUsageRosterProviders(providers)

  const refreshContext = React.useMemo(
    () =>
      actionsAvailable && onRefreshProvider
        ? {
            onRefreshProvider,
            isProviderRefreshing: isProviderRefreshing ?? (() => false)
          }
        : null,
    [actionsAvailable, onRefreshProvider, isProviderRefreshing]
  )

  return (
    <div className="@container w-full text-xs">
      <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span className="text-[13px] font-semibold text-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
          </span>
          <span className="truncate text-[11px]">
            · {t('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')}
          </span>
          <DropdownMenuItem
            onSelect={(event) => {
              event.preventDefault()
              onRefresh()
            }}
            disabled={!actionsAvailable}
            aria-label={t('auto.components.status.bar.StatusBar.3325d996cb', 'Refresh rate limits')}
            className="size-5 justify-center p-0"
          >
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
          </DropdownMenuItem>
        </div>
        <UsageDisplayToggle asMenuItem />
      </div>
      {/* Keep the density picker in the popover so both usage modes are discoverable. */}
      <div className="px-3.5 pb-2.5">
        <SettingsSegmentedControl<StatusBarUsageMode>
          value={statusBarUsageMode}
          onChange={onStatusBarUsageModeChange}
          ariaLabel={t(
            'auto.components.status.bar.UsageRosterPanel.footerDetailAria',
            'Usage footer detail'
          )}
          size="sm"
          equalWidth
          options={[
            {
              value: 'verbose',
              label: t('auto.components.status.bar.UsageRosterPanel.detailed', 'Detailed'),
              tooltip: t(
                'auto.components.status.bar.UsageRosterPanel.detailedTooltip',
                'Full usage with bars, labels, and percentages'
              )
            },
            {
              value: 'compact',
              label: t('auto.components.status.bar.UsageRosterPanel.compact', 'Compact'),
              tooltip: t(
                'auto.components.status.bar.UsageRosterPanel.compactTooltip',
                'Condensed usage: one summary per provider'
              )
            }
          ]}
        />
      </div>
      <div className="border-t border-border/70" />
      {sorted.map((p) => {
        const hasAnyWindow = hasUsageData(p)
        const state = getUsageRosterRowState(p, hasAnyWindow, t)
        const showSignInAction =
          actionsAvailable && state.kind === 'sign-in' && canSignIn(p.provider)
        const noteId = state.note ? `${panelId}-note-${p.provider}` : undefined
        const providerRefreshing = isProviderRefreshing?.(p.provider) ?? false
        const showRowRefresh =
          actionsAvailable &&
          !showSignInAction &&
          Boolean(onRefreshProvider) &&
          needsUsageRefresh(p, now)
        const parts = createUsageRowParts(
          p.provider,
          (actionCount) => (
            <UsageRow
              noteId={noteId}
              p={p}
              display={display}
              state={state}
              showSignInAction={showSignInAction}
              now={now}
              mode={statusBarUsageMode}
              isRefreshing={providerRefreshing}
              reservedActions={actionCount}
            />
          ),
          showRowRefresh
            ? [
                <UsageRefreshRowAction
                  key="refresh"
                  providerName={getProviderDisplayName(p.provider)}
                  isRefreshing={providerRefreshing}
                  onRefresh={() => onRefreshProvider?.(p.provider)}
                />
              ]
            : []
        )
        if (showSignInAction) {
          return (
            <UsageRowGroup
              key={p.provider}
              providerKey={p.provider}
              actions={[]}
              hasChevron={false}
            >
              <DropdownMenuItem
                data-usage-row-item=""
                onSelect={() => onSignIn(p.provider)}
                className="w-full cursor-pointer rounded-none px-3.5 py-2.5"
              >
                {parts.content}
              </DropdownMenuItem>
            </UsageRowGroup>
          )
        }
        const custom = actionsAvailable ? renderRow?.(p, parts) : null
        if (custom) {
          return (
            <UsageProviderRefreshContext.Provider key={p.provider} value={refreshContext}>
              {custom}
            </UsageProviderRefreshContext.Provider>
          )
        }
        return (
          <UsageRowGroup
            key={p.provider}
            providerKey={p.provider}
            actions={parts.actions}
            hasChevron={false}
          >
            <DropdownMenuItem
              data-usage-row-item=""
              aria-describedby={noteId}
              disabled={!actionsAvailable}
              onSelect={() => onOpenProvider(p.provider)}
              className="w-full cursor-pointer rounded-none px-3.5 py-2.5"
            >
              {parts.content}
            </DropdownMenuItem>
          </UsageRowGroup>
        )
      })}
      <div className="border-t border-border/70" />
      <DropdownMenuItem
        disabled={!actionsAvailable}
        onSelect={onUsageDetails}
        className="w-full cursor-pointer justify-between rounded-none px-3.5 py-2.5 text-[13px] text-foreground"
      >
        {t('auto.components.status.bar.UsageRosterPanel.usageDetails', 'Usage details & history')}
        <ChevronRight size={14} className="text-muted-foreground" />
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!actionsAvailable}
        onSelect={onManageAccounts}
        className="w-full cursor-pointer justify-between rounded-none px-3.5 py-2.5 text-[13px] text-foreground"
      >
        {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
        <ChevronRight size={14} className="text-muted-foreground" />
      </DropdownMenuItem>
    </div>
  )
}
