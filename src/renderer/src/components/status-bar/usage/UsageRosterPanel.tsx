import React from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { ProviderIcon } from './provider-usage-panel'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  hasUsageData
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { createPoolGroupLabelIndex } from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { formatPlanLabel } from './usage-roster-formatting'
import { getUsageRosterRowState, type UsageRosterRowState } from './usage-roster-row-state'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { providerPrimaryMaxUsed, shortUsageLabel, usedSections } from './usage-headline-sections'
import { soonestResetLabel } from './usage-reset-caption'
import { formatScopedUsageTitle } from './usage-percentage-label'
import { UsageDisplayToggle } from './usage-meter'
import { DetailMetric } from './usage-roster-metrics'
import { PrepaidBalanceRosterSummary } from './PrepaidBalanceDetails'
import { UsageRosterRowSummary } from './UsageRosterRowSummary'
import { UsageNoteInfo } from './UsageNoteInfo'
import { UsageStatusLabel } from './UsageStatusLabel'

type ProviderId = ProviderRateLimits['provider']

export function UsageRow({
  p,
  display,
  state,
  showSignInAction,
  now,
  mode = 'verbose',
  noteId
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  noteId?: string
  state: UsageRosterRowState
  showSignInAction: boolean
  now: number
  mode?: StatusBarUsageMode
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

  return (
    <div data-usage-mode={mode} className="flex min-w-0 flex-1 flex-col gap-1">
      <div className="flex items-center gap-2.5">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
          <ProviderIcon provider={p.provider} />
        </span>
        <span
          className={cn(
            'shrink truncate text-[13px] font-medium text-foreground',
            // Why: a fixed minimum would leave a gap before the reset that follows a short name.
            showDetails ? 'min-w-0' : 'min-w-14'
          )}
        >
          {name}
          {plan ? <span className="font-normal text-muted-foreground"> · {plan}</span> : null}
        </span>
        {!hasUsage ? (
          <>
            {/* Why one line: a long host would grow the row. The full text is one hover or key away:
                the note (label or icon) when the row has one, else a tooltip on a cut-off label. */}
            {state.statusLabel ? (
              <UsageStatusLabel label={state.statusLabel} note={state.note} />
            ) : state.note ? (
              <UsageNoteInfo note={state.note} />
            ) : null}
            {state.note ? (
              <span id={noteId} hidden>
                {state.note}
              </span>
            ) : null}
            {showSignInAction ? (
              <span className="ml-auto shrink-0 rounded-md border border-border bg-secondary px-2.5 py-0.5 text-xs text-foreground">
                {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
              </span>
            ) : null}
          </>
        ) : showDetails ? (
          soonestReset ? (
            <span data-usage-reset className="shrink-0 text-[11px] text-muted-foreground">
              {soonestReset}
            </span>
          ) : null
        ) : (
          <UsageRosterRowSummary p={p} display={display} now={now} />
        )}
      </div>
      {state.detail ? (
        <span className="pl-[30px] text-[11px] break-words text-muted-foreground">
          {state.detail}
        </span>
      ) : null}
      {showDetails && sections.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pl-[30px]">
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
        <PrepaidBalanceRosterSummary balance={p.prepaidBalance} />
      ) : null}
    </div>
  )
}

/** Detailed/Compact as menu radio items, so the menu's arrow keys reach them and Enter or Space picks one. */
function UsageModeSegments({
  value,
  onChange
}: {
  value: StatusBarUsageMode
  onChange: (mode: StatusBarUsageMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const options: { value: StatusBarUsageMode; label: string; tooltip: string }[] = [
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
  ]
  return (
    <div className="flex w-full items-center rounded-md border border-border bg-background/50 p-0.5">
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(next) => {
          const mode = options.find((option) => option.value === next)?.value
          if (mode) {
            onChange(mode)
          }
        }}
        aria-label={t(
          'auto.components.status.bar.UsageRosterPanel.footerDetailAria',
          'Usage footer detail'
        )}
        className="flex w-full items-center"
      >
        {options.map((option) => (
          <UsageModeSegment key={option.value} {...option} />
        ))}
      </DropdownMenuRadioGroup>
    </div>
  )
}

/** Hover-only tooltip: the labels speak for themselves, and a focus tooltip covers the next row. */
function UsageModeSegment({
  value,
  label,
  tooltip
}: {
  value: StatusBarUsageMode
  label: string
  tooltip: string
}): React.JSX.Element {
  // Set by a pointer move on the segment; cleared by leaving it or by focus a move did not cause.
  const pointerOpenRef = React.useRef(false)
  const movingRef = React.useRef(false)
  const [open, setOpen] = React.useState(false)
  return (
    // Why controlled: Radix also opens on focus, even with a pointer parked on the segment; only an
    // open that a pointer move on this segment started may show it. A hover focuses the menu item
    // inside that same move, so only focus outside a move (keyboard) revokes it.
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && pointerOpenRef.current)}>
      <TooltipTrigger
        asChild
        onFocus={() => {
          if (!movingRef.current) {
            pointerOpenRef.current = false
          }
        }}
        onPointerMove={() => {
          pointerOpenRef.current = true
          movingRef.current = true
          queueMicrotask(() => {
            movingRef.current = false
          })
        }}
        onPointerLeave={() => {
          pointerOpenRef.current = false
        }}
      >
        <DropdownMenuRadioItem
          variant="segment"
          value={value}
          // Why: keep the menu open so the new density shows right away.
          onSelect={(event) => event.preventDefault()}
        >
          {label}
        </DropdownMenuRadioItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

function UsageFooterItem({
  disabled,
  onSelect,
  children
}: {
  disabled: boolean
  onSelect: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    // Why not a native button: it clicks on Space keyup, so typeahead ("manage a") would activate it.
    <DropdownMenuItem
      variant="flush"
      disabled={disabled}
      onSelect={onSelect}
      className="justify-between"
    >
      {children}
      <ChevronRight size={14} className="text-muted-foreground" />
    </DropdownMenuItem>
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
  onOpenProvider: (provider: ProviderId) => void
  onSignIn: (provider: ProviderId) => void
  canSignIn: (provider: ProviderId) => boolean
  onManageAccounts: () => void
  actionsAvailable?: boolean
  onUsageDetails: () => void
  // Return null to use the default row instead of a host-supplied detail/account wrapper.
  renderRow?: (p: ProviderRateLimits, row: React.ReactNode) => React.ReactNode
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
  const maxUsedByProvider = new Map(
    providers.map((provider) => [provider, providerPrimaryMaxUsed(provider, t)])
  )
  const sorted = [...providers].sort(
    (a, b) => (maxUsedByProvider.get(b) ?? -1) - (maxUsedByProvider.get(a) ?? -1)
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
            variant="icon"
          >
            <RefreshCw size={12} className={isRefreshing ? 'animate-spin' : ''} />
          </DropdownMenuItem>
        </div>
        <UsageDisplayToggle asMenuItem />
      </div>
      {/* Keep the density picker in the popover so both usage modes are discoverable. */}
      <div className="px-3.5 pb-2.5">
        <UsageModeSegments value={statusBarUsageMode} onChange={onStatusBarUsageModeChange} />
      </div>
      <div className="border-t border-border/70" />
      {sorted.map((p) => {
        const hasAnyWindow = hasUsageData(p)
        const state = getUsageRosterRowState(p, hasAnyWindow, t)
        const showSignInAction =
          actionsAvailable && state.kind === 'sign-in' && canSignIn(p.provider)
        const noteId = state.note ? `${panelId}-note-${p.provider}` : undefined
        const rowNode = (
          <UsageRow
            noteId={noteId}
            p={p}
            display={display}
            state={state}
            showSignInAction={showSignInAction}
            now={now}
            mode={statusBarUsageMode}
          />
        )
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
        const custom = actionsAvailable ? renderRow?.(p, rowNode) : null
        if (custom) {
          return <React.Fragment key={p.provider}>{custom}</React.Fragment>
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
      <UsageFooterItem disabled={!actionsAvailable} onSelect={onUsageDetails}>
        {t('auto.components.status.bar.UsageRosterPanel.usageDetails', 'Usage details & history')}
      </UsageFooterItem>
      <UsageFooterItem disabled={!actionsAvailable} onSelect={onManageAccounts}>
        {t('auto.components.status.bar.StatusBar.75ded02687', 'Manage Accounts…')}
      </UsageFooterItem>
    </div>
  )
}
