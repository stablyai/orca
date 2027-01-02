import React from 'react'
import { ChevronRight } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { DropdownMenuLateItemsFocus } from '@/components/ui/dropdown-menu-late-items-focus'
import { cn } from '@/lib/class-names'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatCompactExtraUsage } from './format-compact-extra-usage'
import { ProviderIcon } from './provider-usage-labels'
import { UsageRefreshButton } from './UsageRefreshButton'
import { UsageProviderRefreshContext } from './ProviderDetailsMenu'
import { needsUsageRefresh } from './usage-row-actions'
import {
  getUsageWindowSections,
  isSpendWithoutLimit,
  hasCreditsOnlyBalance,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { usageAfterReset } from '../../../../../shared/agent-usage/display/usage-after-reset'
import { createPoolGroupLabelIndex } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { formatPlanLabel } from '@/lib/provider-accounts/usage-roster-formatting'
import { getUsageRowProviderName } from './usage-chip-title'
import {
  getUsageRosterRowState,
  needsKeychainPermission,
  type UsageRosterRowState
} from './usage-roster-row-state'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { shortUsageLabel, sortUsageRosterProviders, usedSections } from './usage-headline-sections'
import { soonestResetLabel } from './usage-reset-caption'
import { formatUsageReading, formatUsageRowReading } from './usage-percentage-label'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import { UsageHeaderRefreshButton, UsageOptionsMenu } from './UsageOptionsMenu'
import type { UsageMachineView } from './use-usage-host-options'
import { UsageMachineSwitcher } from './UsageMachineSwitcher'
import { DetailMetric } from './usage-roster-metrics'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { PrepaidBalanceRosterSummary } from './PrepaidBalanceDetails'
import { UsageRosterRowSummary } from './UsageRosterRowSummary'
import { UsageNoteInfo } from './UsageNoteInfo'
import { UsageRosterRest } from './UsageRosterSkeleton'
import { useUsageRosterSwitch, type UsageRosterLoading } from './use-usage-roster-switch'

type ProviderId = ProviderRateLimits['provider']
const NOT_LOADING: UsageRosterLoading = { isLoading: false, waiting: [] }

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
  const showSpend = isSpendWithoutLimit(p.extraUsage)
  // A credits-only reading (CodeBuddy) has no windows; its balance is the row's value.
  const showCreditsOnly =
    p.extraUsage?.unit === 'credits' &&
    p.extraUsage.enabled &&
    sections.length === 0 &&
    !p.prepaidBalance
  const hasUsage = sections.length > 0 || Boolean(p.prepaidBalance) || showSpend || showCreditsOnly
  const name = getUsageRowProviderName(p)
  const plan = formatPlanLabel(p.planType, p.provider)
  const isCompact = mode === 'compact'
  // Why: Detailed lists every window below, so a top-right summary would repeat one of them.
  const showDetails = hasUsage && !isCompact
  const blocked = showDetails ? getBlockedUsageWindows(p) : null
  const soonestReset = showDetails ? soonestResetLabel(sections, now, intlLocale, t, blocked) : null
  const poolContext = showDetails
    ? {
        poolLabels: createPoolGroupLabelIndex(p.buckets ?? []),
        bucketNames: p.buckets?.length ? new Set(p.buckets.map((bucket) => bucket.name)) : undefined
      }
    : undefined
  const pulseClass = isRefreshing ? 'animate-pulse motion-reduce:animate-none' : undefined
  const statusContent = !hasUsage ? (
    <>
      {state.statusLabel ? (
        <span
          title={isCompact ? state.statusLabel : undefined}
          className={cn(
            'min-w-0 text-[11px] text-muted-foreground',
            isCompact ? 'truncate text-right' : 'break-words',
            pulseClass
          )}
        >
          {state.statusLabel}
        </span>
      ) : null}
      {state.note ? (
        <>
          <UsageNoteInfo note={state.note} />
          <span id={noteId} hidden>
            {state.note}
          </span>
        </>
      ) : null}
      {p.provider === 'antigravity' && !p.usageMetadata?.chatBilledMethod ? (
        <span
          data-usage-placeholder=""
          className={cn(
            'w-9 shrink-0 text-right text-[12px] font-medium tabular-nums text-muted-foreground',
            !isCompact && 'ml-auto',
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
            !isCompact && p.provider !== 'antigravity' && 'ml-auto'
          )}
        >
          {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
        </span>
      ) : null}
    </>
  ) : null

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
          isCompact ? (
            <span className="ml-auto flex min-w-0 items-center justify-end gap-2">
              {statusContent}
            </span>
          ) : (
            statusContent
          )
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
            {state.statusLabel ? (
              <span
                data-usage-status
                title={state.statusLabel}
                className={cn(
                  'min-w-0 max-w-48 shrink truncate text-[11px] text-muted-foreground',
                  pulseClass
                )}
              >
                {state.statusLabel}
              </span>
            ) : null}
            {showSpend || showCreditsOnly ? (
              <span className="ml-auto shrink-0 text-[12px] font-medium tabular-nums">
                {formatCompactExtraUsage(p.extraUsage, t)}
              </span>
            ) : null}
            {action ? <span className="ml-auto shrink-0">{action}</span> : null}
          </>
        ) : (
          // Why the huge shrink: the window name gives way before the provider name truncates.
          <span className="ml-auto flex shrink-9999 items-center gap-2 whitespace-nowrap">
            {state.statusLabel ? (
              <span
                data-usage-status
                title={state.statusLabel}
                className={cn('max-w-40 truncate text-[11px] text-muted-foreground', pulseClass)}
              >
                {state.statusLabel}
              </span>
            ) : null}
            {action}
            <UsageReadingTooltip read={() => formatUsageRowReading(p, display, now, t)}>
              <span className={pulseClass}>
                <UsageRosterRowSummary p={p} display={display} now={now} />
              </span>
            </UsageReadingTooltip>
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
            const blocker = blocked?.get(section.window)
            const reason = formatBlockedUsageReason(p, blocker, now, t)
            return (
              <DetailMetric
                key={section.label}
                section={section}
                label={label}
                display={display}
                read={() => formatUsageReading(p, section, display, t, reason)}
                blocked={blocker !== undefined}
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
  loading = NOT_LOADING,
  renderRow
}: {
  providers: ProviderRateLimits[]
  display: UsagePercentageDisplay
  machine?: UsageMachineView
  loading?: UsageRosterLoading
  statusBarUsageMode: StatusBarUsageMode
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
    }),
    true,
    true // Submenus also show ages, such as "Last read 5m ago".
  )
  // Why primary-only: a spent Fable/MCP window must not push a healthy provider to the top.
  const sorted = sortUsageRosterProviders(
    providers.map((provider) => usageAfterReset(provider, now))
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
    order: sorted.map((p) => p.provider),
    mode: statusBarUsageMode,
    machineKey: `${machine?.pickedHostId}|${machine?.shownHostId}`
  })

  const showMachineSwitcher =
    machine !== undefined && (machine.hasOtherMachines || machine.pickedHostId !== null)

  return (
    <div className="@container w-full text-xs">
      <div className="flex items-center justify-between gap-2 px-3.5 pb-2 pt-3">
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
        className="overflow-hidden [interpolate-size:allow-keywords]"
      >
        {sorted.map((p) => {
          // Why: actions follow the raw reading; a passed reset changes only the numbers drawn.
          const reading = providers.find(({ provider }) => provider === p.provider) ?? p
          const hasAnyWindow = hasUsageData(p)
          // A kept credits balance beside an error must not suppress the failure label.
          const state = getUsageRosterRowState(
            p,
            hasAnyWindow && !(p.status === 'error' && hasCreditsOnlyBalance(p)),
            t,
            statusBarUsageMode
          )
          const showSignInAction =
            actionsAvailable && state.kind === 'sign-in' && canSignIn(p.provider)
          const noteId = state.note ? `${panelId}-note-${p.provider}` : undefined
          const providerRefreshing = isProviderRefreshing?.(p.provider) ?? false
          const showRowRefresh =
            actionsAvailable &&
            !showSignInAction &&
            Boolean(onRefreshProvider) &&
            needsUsageRefresh(reading, now)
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
          if (
            actionsAvailable &&
            onRefreshProvider &&
            !hasAnyWindow &&
            needsKeychainPermission(reading)
          ) {
            return (
              <DropdownMenuItem
                key={p.provider}
                aria-describedby={noteId}
                onSelect={(event) => {
                  event.preventDefault()
                  onRefreshProvider(p.provider)
                }}
                className="w-full cursor-pointer rounded-none px-3.5 py-2.5"
              >
                {rowNode}
              </DropdownMenuItem>
            )
          }
          const custom = actionsAvailable ? renderRow?.(reading, rowNode, buildRow) : null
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
        <UsageRosterRest
          isLoading={loading.isLoading}
          isEmpty={sorted.length === 0}
          rows={waitingRows}
          mode={statusBarUsageMode}
        />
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
