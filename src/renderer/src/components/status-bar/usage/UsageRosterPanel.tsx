import React from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { recomputeOn } from '@/lib/recompute-on'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatTimeAgo, ProviderIcon } from './provider-usage-panel'
import { UsageOptionsMenu } from './UsageOptionsMenu'
import type {
  StatusBarUsageAgentId,
  StatusBarUsageAgentItem
} from '../composition/StatusBarVisibilityMenu'
import { UsageRefreshButton } from './UsageRefreshButton'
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
import { DetailMetric } from './usage-roster-metrics'
import { PrepaidBalanceRosterSummary } from './PrepaidBalanceDetails'
import { UsageRosterRowSummary } from './UsageRosterRowSummary'
import { UsageNoteInfo } from './UsageNoteInfo'
import { UsageDetailsSubmenu } from './UsageDetailsSubmenu'
import { getAccountOwnerKey } from '../accounts/owner-account-rows'
import type { OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

type ProviderId = ProviderRateLimits['provider']

export function UsageRow({
  p,
  display,
  state,
  showSignInAction,
  now,
  mode = 'verbose',
  noteId,
  onRefresh,
  isRefreshing = false,
  action
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  noteId?: string
  state: UsageRosterRowState
  showSignInAction: boolean
  now: number
  mode?: StatusBarUsageMode
  onRefresh?: () => void
  isRefreshing?: boolean
  action?: React.ReactNode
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

  return (
    <div data-usage-mode={mode} className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
          <ProviderIcon provider={p.provider} />
        </span>
        <span
          className={cn(
            'flex shrink items-center gap-0.5 text-[13px] font-medium text-foreground',
            // Why: a fixed minimum would leave a gap before the reset that follows a short name.
            showDetails ? 'min-w-0' : 'min-w-14'
          )}
        >
          <span className="truncate">
            {name}
            {plan ? <span className="font-normal text-muted-foreground"> · {plan}</span> : null}
          </span>
          {onRefresh ? (
            <UsageRefreshButton
              providerName={name}
              isRefreshing={isRefreshing}
              onRefresh={onRefresh}
              stopRowEvents
            />
          ) : null}
        </span>
        {!hasUsage ? (
          <>
            {/* Why wrap: the chip shows only an alert, so this row is where the message is read. */}
            <span
              className={cn('min-w-0 text-[11px] break-words text-muted-foreground', pulseClass)}
            >
              {state.statusLabel}
            </span>
            {state.note ? (
              <>
                <UsageNoteInfo note={state.note} />
                <span id={noteId} hidden>
                  {state.note}
                </span>
              </>
            ) : null}
            {p.provider === 'antigravity' ? (
              <span
                data-usage-placeholder=""
                className={cn(
                  'ml-auto w-9 shrink-0 text-right text-[12px] font-medium tabular-nums text-muted-foreground',
                  pulseClass
                )}
              >
                --
              </span>
            ) : null}
            {showSignInAction ? (
              <span
                className={cn(
                  'shrink-0 rounded-md border border-border bg-secondary px-2.5 py-0.5 text-xs text-foreground',
                  p.provider !== 'antigravity' && 'ml-auto'
                )}
              >
                {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
              </span>
            ) : null}
          </>
        ) : showDetails ? (
          <>
            {soonestReset ? (
              <span
                data-usage-reset
                className={cn('shrink-0 text-[11px] text-muted-foreground', pulseClass)}
              >
                {soonestReset}
              </span>
            ) : null}
            {action ? <span className="ml-auto shrink-0">{action}</span> : null}
          </>
        ) : (
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {action}
            <span className={pulseClass}>
              <UsageRosterRowSummary p={p} display={display} now={now} />
            </span>
          </span>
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
  ownerUsage,
  agentItems,
  onToggleAgent,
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
  ownerUsage?: OwnerUsageRateLimits
  onUsageDetails?: () => void
  agentItems?: readonly StatusBarUsageAgentItem[]
  onToggleAgent?: (id: StatusBarUsageAgentId) => void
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

  const latestUpdatedAt = providers.reduce(
    (max, provider) => (provider.updatedAt > max ? provider.updatedAt : max),
    0
  )
  // Why: formatTimeAgo reads Date.now(); recomputeOn ties React Compiler's cache to the clock tick.
  const updatedLabel = isRefreshing
    ? t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')
    : latestUpdatedAt > 0
      ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
          time: recomputeOn([now], () => formatTimeAgo(latestUpdatedAt, t))
        })
      : null

  return (
    <div className="@container w-full text-xs">
      <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
        <span className="text-[13px] font-semibold text-foreground">
          {t('auto.components.status.bar.UsageRosterPanel.title', 'Usage')}
        </span>
        <div className="flex min-w-0 items-center gap-1 text-muted-foreground">
          {updatedLabel ? <span className="truncate text-[11px]">{updatedLabel}</span> : null}
          <DropdownMenuItem
            asChild
            onSelect={(event) => {
              event.preventDefault()
              onRefresh()
            }}
            disabled={!actionsAvailable}
          >
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={t(
                'auto.components.status.bar.StatusBar.3325d996cb',
                'Refresh rate limits'
              )}
            >
              <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
            </Button>
          </DropdownMenuItem>
          <UsageOptionsMenu
            display={display}
            statusBarUsageMode={statusBarUsageMode}
            onStatusBarUsageModeChange={onStatusBarUsageModeChange}
            agentItems={agentItems}
            onToggleAgent={onToggleAgent}
          />
        </div>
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
        const buildRow = (action?: React.ReactNode): React.ReactNode => (
          <UsageRow
            noteId={noteId}
            p={p}
            display={display}
            state={state}
            showSignInAction={showSignInAction}
            now={now}
            mode={statusBarUsageMode}
            onRefresh={showRowRefresh ? () => onRefreshProvider?.(p.provider) : undefined}
            isRefreshing={providerRefreshing}
            action={action}
          />
        )
        const rowNode = buildRow()
        if (showSignInAction) {
          return (
            <DropdownMenuItem
              key={p.provider}
              onSelect={() => onSignIn(p.provider)}
              className="w-full cursor-pointer rounded-none px-3.5 py-2.5"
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
            className="w-full cursor-pointer rounded-none px-3.5 py-2.5"
          >
            {rowNode}
          </DropdownMenuItem>
        )
      })}
      <div className="border-t border-border/70" />
      {ownerUsage ? (
        <UsageDetailsSubmenu
          key={ownerUsage.owner ? getAccountOwnerKey(ownerUsage.owner) : 'none'}
          providers={sorted}
          ownerUsage={ownerUsage}
          display={display}
          now={now}
          disabled={!actionsAvailable}
          canSignIn={canSignIn}
          onSignIn={onSignIn}
          onManageAccounts={onManageAccounts}
        />
      ) : (
        <DropdownMenuItem disabled className="w-full justify-between">
          {t('auto.components.status.bar.UsageDetails.title', 'Usage details')}
          <ChevronRight size={14} className="text-muted-foreground" />
        </DropdownMenuItem>
      )}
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
