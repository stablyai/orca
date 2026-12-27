import React from 'react'
import { ChevronRight } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { DropdownMenuLateItemsFocus } from '@/components/ui/dropdown-menu-late-items-focus'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { UsageProviderRefreshContext } from './UsageRefreshButton'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getUsageRosterRowState } from './usage-roster-row-state'
import { UsageHeaderRefreshButton, UsageOptionsMenu } from './UsageOptionsMenu'
import type { UsageMachineView } from './use-usage-host-options'
import { UsageMachineSwitcher } from './UsageMachineSwitcher'
import { useResetCountdownClock } from './useResetCountdownClock'
import { USAGE_ROSTER_GRID_CLASS, UsageRow, getRowResets } from './UsageRosterRowSummary'
import { UsageRosterRest } from './UsageRosterSkeleton'
import { useUsageRosterSwitch, type UsageRosterLoading } from './use-usage-roster-switch'

type ProviderId = ProviderRateLimits['provider']
const NOT_LOADING: UsageRosterLoading = { isLoading: false, waiting: [] }

/** Render one usage row per provider; hosts can wrap rows with account controls or detail menus. */
export function UsageRosterPanel({
  providers,
  resetNow,
  display,
  isRefreshing,
  onRefresh,
  isProviderRefreshing,
  onRefreshProvider,
  onOpenProvider,
  onSignIn,
  canSignIn,
  onManageAccounts,
  onOpenUsageDetails,
  actionsAvailable = true,
  machine,
  loading = NOT_LOADING,
  renderRow
}: {
  /** As drawn: already sorted, and each limit at 0% once its reset passed. */
  providers: ProviderRateLimits[]
  /** When a limit was last seen to reset; countdowns never lag behind it. */
  resetNow: number
  display: UsagePercentageDisplay
  machine?: UsageMachineView
  loading?: UsageRosterLoading
  isRefreshing: boolean
  onRefresh: () => void
  isProviderRefreshing?: (provider: ProviderId) => boolean
  onRefreshProvider?: (provider: ProviderId) => void
  onOpenProvider: (provider: ProviderId) => void
  onSignIn: (provider: ProviderId) => void
  canSignIn: (provider: ProviderId) => boolean
  onManageAccounts: () => void
  actionsAvailable?: boolean
  onOpenUsageDetails?: () => void
  // Return null to use the default row instead of a host-supplied detail/account wrapper.
  renderRow?: (
    p: ProviderRateLimits,
    row: React.ReactNode,
    renderRowWithAction: (action: React.ReactNode) => React.ReactNode
  ) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const panelId = React.useId()
  // Why a 10 s grid: agents' countdowns share ticks instead of redrawing the list for each one.
  const countdownNow = useResetCountdownClock(
    providers
      .flatMap(getRowResets)
      .map((resetsAt) => resetsAt && Math.ceil(resetsAt / 10_000) * 10_000),
    true,
    true // Submenus also show ages, such as "Last read 5m ago".
  )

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

  const { bodyRef, beforeChange, waitingRows } = useUsageRosterSwitch({
    loading,
    order: providers.map((p) => p.provider),
    machineKey: `${machine?.pickedHostId}|${machine?.shownHostId}`
  })

  const showMachineSwitcher =
    machine !== undefined && (machine.hasOtherMachines || machine.pickedHostId !== null)

  return (
    <div className="w-full text-xs">
      {/* Zero intrinsic width: only the agents' rows decide how wide the popover is. */}
      <div className="flex w-0 min-w-full items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-foreground">
          <span className="shrink-0 text-[13px] font-semibold text-foreground">
            {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
          </span>
          {showMachineSwitcher && machine ? (
            <UsageMachineSwitcher machine={machine} onBeforeChange={beforeChange} />
          ) : (
            <span className="truncate text-[11px]">
              · {t('auto.components.status.bar.UsageRosterPanel.allAgents', 'all agents')}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <UsageHeaderRefreshButton
            disabled={!actionsAvailable}
            isRefreshing={isRefreshing}
            onRefresh={onRefresh}
          />
          <UsageOptionsMenu />
        </div>
      </div>
      <div className="border-t border-border/70" />
      {/* Outside the busy body, which may hold back what it contains. */}
      <span role="status" className="sr-only">
        {loading.isLoading
          ? t('auto.components.status.bar.UsageRosterPanel.loadingUsage', 'Loading usage…')
          : null}
      </span>
      <div
        ref={bodyRef}
        data-usage-roster-body=""
        aria-busy={loading.isLoading}
        className={cn(USAGE_ROSTER_GRID_CLASS, 'content-start [interpolate-size:allow-keywords]')}
      >
        {providers.map((p) => {
          const hasAnyWindow = hasUsageData(p)
          const state = getUsageRosterRowState(p, hasAnyWindow, t, 'verbose')
          const showSignInAction =
            actionsAvailable && state.kind === 'sign-in' && canSignIn(p.provider)
          const noteId = state.note ? `${panelId}-note-${p.provider}` : undefined
          const buildRow = (action?: React.ReactNode): React.ReactNode => (
            <UsageRow
              noteId={noteId}
              p={p}
              display={display}
              state={state}
              showSignInAction={showSignInAction}
              now={Math.max(countdownNow, resetNow)}
              isRefreshing={isProviderRefreshing?.(p.provider) ?? false}
              action={action}
            />
          )
          const rowNode = buildRow()
          if (showSignInAction) {
            return (
              <DropdownMenuItem
                key={p.provider}
                onSelect={() => onSignIn(p.provider)}
                className="cursor-pointer"
              >
                {rowNode}
              </DropdownMenuItem>
            )
          }
          const custom = actionsAvailable ? renderRow?.(p, rowNode, buildRow) : null
          if (custom) {
            return (
              <UsageProviderRefreshContext.Provider key={p.provider} value={refreshContext}>
                {custom}
              </UsageProviderRefreshContext.Provider>
            )
          }
          return (
            <DropdownMenuItem
              key={p.provider}
              aria-describedby={noteId}
              disabled={!actionsAvailable}
              onSelect={() => onOpenProvider(p.provider)}
              className="cursor-pointer"
            >
              {rowNode}
            </DropdownMenuItem>
          )
        })}
        <UsageRosterRest
          isLoading={loading.isLoading}
          isEmpty={providers.length === 0}
          rows={waitingRows}
        />
      </div>
      <div className="border-t border-border/70" />
      <DropdownMenuItem
        disabled={!actionsAvailable || !onOpenUsageDetails}
        variant="roster-row"
        onSelect={onOpenUsageDetails}
      >
        {t('auto.components.status.bar.UsageDetails.title', 'Usage details')}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={!actionsAvailable}
        onSelect={onManageAccounts}
        variant="roster-row"
      >
        {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
        <ChevronRight size={14} className="text-muted-foreground" />
      </DropdownMenuItem>
      <DropdownMenuLateItemsFocus />
    </div>
  )
}
