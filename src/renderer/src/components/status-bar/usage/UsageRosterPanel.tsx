import React from 'react'
import { ChevronRight } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { DropdownMenuLateItemsFocus } from '@/components/ui/dropdown-menu-late-items-focus'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { UsageProviderRefreshContext } from './UsageRefreshButton'
import {
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getUsageRosterRowState } from './usage-roster-row-state'
import { sortUsageRosterProviders } from './usage-headline-sections'
import { UsageHeaderRefreshButton, UsageOptionsMenu } from './UsageOptionsMenu'
import type { UsageMachineView } from './use-usage-host-options'
import { UsageMachineSwitcher } from './UsageMachineSwitcher'
import { USAGE_ROSTER_GRID_CLASS, UsageRow } from './UsageRosterRow'

type ProviderId = ProviderRateLimits['provider']

/** Render one usage row per provider; hosts can wrap rows with account controls or detail menus. */
export function UsageRosterPanel({
  providers,
  display,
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
  machine,
  renderRow
}: {
  providers: ProviderRateLimits[]
  display: UsagePercentageDisplay
  machine?: UsageMachineView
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
  // Return null to use the default row instead of a host-supplied detail/account wrapper.
  renderRow?: (
    p: ProviderRateLimits,
    row: React.ReactNode,
    renderRowWithAction: (action: React.ReactNode) => React.ReactNode
  ) => React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const panelId = React.useId()
  // Why: one boundary-scheduled clock keeps every open row current without per-provider timers.
  const now = useResetCountdownClock(
    providers.flatMap((provider) => {
      const resets = getUsageWindowSections(provider).flatMap((section) =>
        section.window ? [section.window.resetsAt] : []
      )
      const retryAtMs = provider.status === 'error' ? provider.usageMetadata?.retryAtMs : undefined
      return typeof retryAtMs === 'number' && Number.isFinite(retryAtMs)
        ? [...resets, retryAtMs]
        : resets
    })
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
            <UsageMachineSwitcher machine={machine} />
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
      <div className={USAGE_ROSTER_GRID_CLASS}>
        {sorted.map((p) => {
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
              now={now}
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
                className="cursor-pointer rounded-none px-3.5"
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
              className="cursor-pointer rounded-none px-3.5"
            >
              {rowNode}
            </DropdownMenuItem>
          )
        })}
      </div>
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
      <DropdownMenuLateItemsFocus />
    </div>
  )
}
