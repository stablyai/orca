import React from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { isSpendWithoutLimit } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatCompactExtraUsage } from './format-compact-extra-usage'
import { PrepaidBalanceRosterSummary } from './PrepaidBalanceDetails'
import { ProviderIcon } from './provider-usage-labels'
import { getUsageRowProviderName } from './usage-chip-title'
import {
  getHeadlineLimits,
  getUsageHeadlineSection,
  type UsageSection
} from './usage-headline-sections'
import { formatPlanLabel } from '@/lib/provider-accounts/usage-roster-formatting'
import { getUsageRosterRowLabel, type UsageRosterRowState } from './usage-roster-row-state'
import { UsageLimitLines, UsageListContext, UsageListTimeContext } from './UsageLimitLines'
import { UsageNoteInfo } from './UsageNoteInfo'

/** One column set for every agent: name, limit with its bar, reset, chevron. Narrow windows put the limits under the name. */
export const USAGE_ROSTER_GRID_CLASS =
  'grid max-h-[min(400px,50vh)] overflow-x-hidden overflow-y-auto scrollbar-sleek grid-cols-[minmax(0,1fr)_max-content_max-content_max-content] gap-x-2 max-[480px]:grid-cols-[minmax(0,1fr)_0px_0px_max-content] *:col-span-full *:grid *:grid-cols-subgrid *:items-center *:gap-x-2 *:px-3.5 *:py-2'

/** A row's limits: its middle columns, or a line under the name in a narrow window. */
export const ROW_LIMITS_CLASS =
  'col-span-2 grid grid-cols-subgrid text-xs max-[480px]:col-span-full max-[480px]:grid-cols-[minmax(0,1fr)_max-content] max-[480px]:gap-x-2 max-[480px]:pl-[30px] max-[480px]:**:data-usage-label:mr-auto max-[480px]:**:data-usage-label:text-left'

/** Text that wraps inside the popover instead of widening it. */
const WRAP_CLASS = 'w-0 min-w-full break-words'

/** The limits a row draws, at most two. */
export function getRowLimits(p: ProviderRateLimits, t?: Translate): UsageSection[] {
  // Why 'all': the status bar's own number must be one of the two lines.
  const headline = getUsageHeadlineSection(p, t, 'all')
  return headline ? getHeadlineLimits(p, headline.window, t) : []
}

/** The resets a row counts down to; a blocked limit's is its blocker's. */
export function getRowResets(p: ProviderRateLimits): (number | null)[] {
  const blocked = getBlockedUsageWindows(p)
  return getRowLimits(p).map(({ window }) => blocked.get(window)?.resetsAt ?? window.resetsAt)
}

/** An agent's name and plan beside the status bar's limit and its most-used other one. */
export function UsageRow({
  p,
  display,
  state,
  showSignInAction,
  now,
  noteId,
  isRefreshing = false,
  action
}: {
  p: ProviderRateLimits
  display: UsagePercentageDisplay
  noteId?: string
  state: UsageRosterRowState
  showSignInAction: boolean
  now: number
  isRefreshing?: boolean
  action?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const limits = getRowLimits(p, t)
  const plan = formatPlanLabel(p.planType, p.provider)
  const showSpend = isSpendWithoutLimit(p.extraUsage)
  const pulseClass = isRefreshing ? 'animate-pulse motion-reduce:animate-none' : undefined

  return (
    <div className="col-span-3 grid grid-cols-subgrid items-center gap-x-2">
      <div className="flex min-w-0 items-center gap-2.5 max-[480px]:col-span-full">
        <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
          <ProviderIcon provider={p.provider} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col text-[13px] leading-5 font-medium text-foreground">
          <span className="truncate">{getUsageRowProviderName(p)}</span>
          {plan ? (
            <span className="truncate text-2xs font-normal text-muted-foreground">{plan}</span>
          ) : null}
        </span>
        {action}
      </div>
      <div className={cn(ROW_LIMITS_CLASS, pulseClass)}>
        {limits.length > 0 ? (
          <UsageListContext value={display}>
            <UsageListTimeContext value={now}>
              <UsageLimitLines limits={p} sections={limits} summary />
            </UsageListTimeContext>
          </UsageListContext>
        ) : p.prepaidBalance || showSpend ? null : (
          <UsageRowStatus p={p} state={state} noteId={noteId} showSignInAction={showSignInAction} />
        )}
        {showSpend ? (
          <span
            data-usage-balance
            className="col-span-full text-right font-medium tabular-nums text-foreground"
          >
            {formatCompactExtraUsage(p.extraUsage, t)}
          </span>
        ) : null}
      </div>
      {state.detail ? (
        <span className="col-span-full pl-[30px] text-2xs text-muted-foreground">
          <span className={cn('block', WRAP_CLASS)}>{state.detail}</span>
        </span>
      ) : null}
      {limits.length === 0 && p.prepaidBalance ? (
        <div
          className={cn(
            'col-span-full',
            WRAP_CLASS,
            p.prepaidBalance.entries.length === 0 && 'pl-[30px] text-[11px]',
            pulseClass
          )}
        >
          <PrepaidBalanceRosterSummary balance={p.prepaidBalance} />
        </div>
      ) : null}
    </div>
  )
}

/** What a row without a reading says: loading, signed out, failed, API key or cloud billing. */
function UsageRowStatus({
  p,
  state,
  noteId,
  showSignInAction
}: {
  p: ProviderRateLimits
  state: UsageRosterRowState
  noteId?: string
  showSignInAction: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = getUsageRosterRowLabel(state, t)
  return (
    // Why 160px: about what a limit takes, so a list with only text keeps the column and long text wraps.
    <div className="col-span-full flex w-[160px] min-w-full items-center gap-2 text-muted-foreground">
      {label ? <span className="min-w-0 break-words">{label}</span> : null}
      {state.note ? (
        <>
          <UsageNoteInfo note={state.note} />
          <span id={noteId} hidden>
            {state.note}
          </span>
        </>
      ) : null}
      {p.provider === 'antigravity' && !p.usageMetadata?.chatBilledMethod ? (
        <span data-usage-placeholder="" className="ml-auto shrink-0 font-medium tabular-nums">
          --
        </span>
      ) : null}
      {showSignInAction ? (
        <span
          className={cn(
            'shrink-0 rounded-md border border-border bg-secondary px-2.5 py-0.5 text-foreground',
            p.provider !== 'antigravity' && 'ml-auto'
          )}
        >
          {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
        </span>
      ) : null}
    </div>
  )
}
