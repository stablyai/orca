import React, { useEffect, useRef, useState } from 'react'
import { Check, Info } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasUsageData } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { useStatusBarController } from '../composition/use-status-bar-controller'
import { getUsageRowProviderName } from '../usage/usage-chip-title'
import { getUsageHeadlineSection, shortUsageLabel } from '../usage/usage-headline-sections'
import { getUsageHealthTone } from '../usage/usage-health-tone'
import { formatUsagePercentageLabel } from '../usage/usage-percentage-label'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { validResetAt } from '../usage/usage-reset-caption'
import { isUsageStatusNotice } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { ProviderIcon, ProviderPanel, formatTimeAgo } from '../usage/provider-usage-panel'
import { UsageRefreshButton } from '../usage/UsageRefreshButton'
import { canRefreshProviderUsage } from '../usage/usage-row-actions'
import { getUsageRosterRowState } from '../usage/usage-roster-row-state'
import { AccountUsageReading } from './AccountUsageGauge'

export type PickerView = {
  controller: NonNullable<ReturnType<typeof useStatusBarController>>
  query: string
  selected: ProviderRateLimits['provider'] | undefined
}

type AccountChoice = {
  id: string | null
  label: string
  detail?: string | null
  active: boolean
  limits?: ProviderRateLimits | null
  fallback?: React.ReactNode
  fetching?: boolean
  signIn?: () => void
  signingIn?: boolean
  select?: () => Promise<'switched' | 'review' | void>
}

function matches(query: string, ...parts: (string | null | undefined)[]): boolean {
  const haystack = parts.join(' ').toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word))
}

function ChoiceUsage({
  row,
  picker
}: {
  row: AccountChoice
  picker: PickerView
}): React.JSX.Element {
  const t = useTranslate()
  const display = picker.controller.usagePercentageDisplay
  const section = row.limits && getUsageHeadlineSection(row.limits, t)
  const reset = validResetAt(section?.window.resetsAt)
  const expired = useNowSnapshot(60000, (now) => reset !== null && reset <= now, reset !== null)
  if (!section || !row.limits) {
    if (row.fetching || row.limits?.status === 'fetching') {
      return <AccountUsageReading />
    }
    const state = row.limits && getUsageRosterRowState(row.limits, hasUsageData(row.limits), t)
    return (
      <span className="whitespace-normal text-xs text-muted-foreground">
        {row.fallback ?? state?.statusLabel ?? t('accounts.picker.noData', 'No data')}
      </span>
    )
  }
  const used = section.window.usedPercent
  const stale =
    (expired && used > 0) || (row.limits.status === 'error' && !isUsageStatusNotice(row.limits))
  const label =
    section.window === row.limits.weekly
      ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
      : shortUsageLabel(row.limits, section, false, t)
  return (
    <span className="flex min-w-0 flex-col items-end text-xs font-normal tabular-nums">
      <span
        className={cn(
          'flex max-w-full items-center gap-1.5 @max-[350px]/picker:flex-col @max-[350px]/picker:items-end @max-[350px]/picker:gap-0',
          !stale && getUsageHealthTone(used) !== 'healthy' && 'text-status-warning-foreground',
          stale && 'text-muted-foreground'
        )}
      >
        <span className="truncate text-2xs text-muted-foreground">{label}</span>
        <span>{formatUsagePercentageLabel(used, display, t)}</span>
      </span>
      {stale && (
        <span className="text-2xs text-muted-foreground">
          {t('accounts.picker.lastKnown', 'Last known')}
        </span>
      )}
    </span>
  )
}

function AccountChoiceRow({
  row,
  provider,
  picker,
  busy,
  onReview,
  reset
}: {
  row: AccountChoice
  provider: ProviderRateLimits
  picker: PickerView
  busy: boolean
  onReview: () => void
  reset?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const choice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (expanded) {
      choice.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [expanded])
  const { controller } = picker
  const name = getUsageRowProviderName(provider)
  const details = t('accounts.picker.details', 'Account details')
  const usage = row.limits
  const showDetails = () => setExpanded(!expanded)
  const inspect = !row.select && !row.signIn
  const onClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (busy && !inspect) {
      return
    }
    if (!row.select) {
      const action = row.signIn ?? showDetails
      action()
      return
    }
    const button = event.currentTarget
    const result = await row.select()
    // An old selection must never close a different picker or host.
    if (!button.isConnected) {
      return
    }
    if (result === 'review') {
      onReview()
    } else if (result === 'switched') {
      controller.handleUsageMenuOpenChange(false)
    }
  }
  const canRefresh = row.active && canRefreshProviderUsage(provider.provider)
  const signIn = t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')
  const signInText = row.signingIn ? t('accounts.picker.signingIn', 'Signing in…') : signIn
  return (
    <div ref={choice}>
      <div
        data-current={row.active || undefined}
        className="flex items-center rounded-md data-[current=true]:bg-accent"
      >
        <Button
          variant="ghost-inset"
          size="menu-launch"
          aria-disabled={(busy && !inspect) || undefined}
          data-account-choice=""
          aria-current={row.active || undefined}
          aria-expanded={inspect ? expanded : undefined}
          onClick={onClick}
          className="h-auto min-h-12 min-w-0 flex-1 justify-start text-left"
        >
          <span className="sr-only">
            {row.select
              ? t('accounts.picker.switchTo', 'Switch to')
              : row.signIn
                ? signIn
                : details}{' '}
            {name}
          </span>
          <span className="flex w-4 shrink-0 justify-center">
            {row.active && <Check className="size-4" />}
          </span>
          <span className="min-w-0 flex-1 whitespace-normal py-2 [overflow-wrap:anywhere]">
            <span className="block">{row.label}</span>
            {row.detail && (
              <span className="block text-xs font-normal text-muted-foreground">{row.detail}</span>
            )}
          </span>
          <span className="min-w-0 max-w-[42%] text-right">
            {row.signIn ? (
              <span className="text-xs">{signInText}</span>
            ) : (
              <ChoiceUsage row={row} picker={picker} />
            )}
          </span>
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost-muted-inset"
              size="icon-toolbar"
              className="pointer-coarse:size-10"
              tabIndex={inspect ? -1 : undefined}
              aria-label={[details, name, row.label, row.detail].filter(Boolean).join(' · ')}
              aria-expanded={expanded}
              onClick={showDetails}
            >
              <Info className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('auto.components.status.bar.UsageRosterPanel.openDetails', 'Open usage details')}
          </TooltipContent>
        </Tooltip>
      </div>
      {expanded && (
        <div className="space-y-2 p-3 text-xs">
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span>
              {usage?.updatedAt
                ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
                    time: formatTimeAgo(usage.updatedAt, t)
                  })
                : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')}
            </span>
            {canRefresh && (
              <UsageRefreshButton
                providerName={name}
                isRefreshing={controller.isProviderRefreshing(provider.provider)}
                onRefresh={() => void controller.handleRefreshProvider(provider.provider)}
              />
            )}
          </div>
          {usage ? (
            <ProviderPanel
              p={usage}
              embedded
              showResetCredits={false}
              usagePercentageDisplay={controller.usagePercentageDisplay}
            />
          ) : (
            row.fallback
          )}
          {row.active && !row.signIn && usage && reset}
          <Button
            variant="outline"
            size="toolbar"
            onClick={() => controller.handleOpenProviderAccounts(provider.provider)}
          >
            {t('accounts.picker.providerSettings', '{{provider}} settings', { provider: name })}
          </Button>
        </div>
      )}
    </div>
  )
}

export function ProviderUsage({
  provider,
  picker
}: {
  provider: ProviderRateLimits
  picker: PickerView
}): React.JSX.Element | null {
  const t = useTranslate()
  const { controller, query } = picker
  const name = getUsageRowProviderName(provider)
  if (query && !matches(query, name, provider.provider, provider.planType)) {
    return null
  }
  const state = getUsageRosterRowState(
    provider,
    hasUsageData(provider),
    t,
    controller.statusBarUsageMode
  )
  const canRefresh =
    canRefreshProviderUsage(provider.provider) &&
    !provider.usageMetadata?.unverifiableOwner &&
    !provider.usageMetadata?.ownerNotSetUp
  return (
    <section aria-label={name} className="space-y-3 p-2 text-xs">
      <ProviderPanel
        p={provider}
        usagePercentageDisplay={controller.usagePercentageDisplay}
        refreshButton={
          canRefresh && (
            <UsageRefreshButton
              providerName={name}
              isRefreshing={controller.isProviderRefreshing(provider.provider)}
              onRefresh={() => void controller.handleRefreshProvider(provider.provider)}
            />
          )
        }
      />
      {(provider.apiSpend || provider.usageMetadata?.ownerNotSetUp) && state.statusLabel && (
        <p>{state.statusLabel}</p>
      )}
      {state.note && <p className="text-muted-foreground">{state.note}</p>}
      {state.detail && <p className="text-muted-foreground">{state.detail}</p>}
      {state.kind === 'sign-in' && controller.canSignInFromUsageRow(provider.provider) && (
        <Button
          variant="outline"
          size="toolbar"
          onClick={() => controller.handleOpenProviderAccounts(provider.provider)}
        >
          {t('auto.components.status.bar.StatusBar.c35af53b73', 'Sign in')}
        </Button>
      )}
    </section>
  )
}

export function AccountPickerGroup({
  picker,
  provider,
  rows,
  onOpenChange,
  busy,
  runtime,
  reset,
  dialog,
  notice
}: {
  picker: PickerView
  provider: ProviderRateLimits
  rows: AccountChoice[]
  onOpenChange: (open: boolean) => void
  busy: boolean
  runtime?: React.ReactNode
  reset?: React.ReactNode
  dialog?: React.ReactNode
  notice?: React.ReactNode
}): React.JSX.Element | null {
  const t = useTranslate()
  const { query, selected } = picker
  const noticeRef = useRef<HTMLDivElement>(null)
  const shown = !!query || selected === provider.provider
  useEffect(() => {
    onOpenChange(shown)
  }, [shown, onOpenChange])
  if (!shown) {
    return null
  }
  if (!rows.length) {
    return <ProviderUsage provider={provider} picker={picker} />
  }
  const name = getUsageRowProviderName(provider)
  const results = rows.filter((row) =>
    matches(query, name, provider.provider, row.label, row.detail, row.limits?.planType)
  )
  if (!results.length) {
    return null
  }
  const priority = (row: AccountChoice) =>
    row.active ? 0 : row.signIn ? 3 : row.id === null ? 2 : 1
  results.sort((a, b) => priority(a) - priority(b))
  const current = rows.find((row) => row.active)
  return (
    <section
      aria-label={name}
      data-many-accounts={rows.length > 4 ? '' : undefined}
      aria-busy={busy}
    >
      {runtime}
      <div className="sticky -top-2 z-10 flex items-center gap-1.5 bg-panel-surface px-2 py-1.5 text-xs">
        {(query || picker.controller.rosterProviders.length === 1) && (
          <ProviderIcon provider={provider.provider} size={14} />
        )}
        <h4 className="font-semibold">{name}</h4>
        <span className="mr-auto text-muted-foreground">{results.length}</span>
        {current && (
          <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
            <Check className="size-3.5 shrink-0" />
            {query || rows.length > 4 ? (
              <span className="truncate">
                {t('accounts.picker.current', 'Current')} · {current.label}
              </span>
            ) : provider.provider === 'codex' ? (
              t('accounts.picker.newSessions', 'For new sessions')
            ) : (
              t('accounts.picker.current', 'Current')
            )}
          </span>
        )}
      </div>
      <div
        tabIndex={-1}
        ref={noticeRef}
        role="status"
        className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {notice}
      </div>
      {results.map((row) => (
        <AccountChoiceRow
          key={row.id ?? 'system'}
          row={row}
          provider={provider}
          picker={picker}
          busy={busy}
          onReview={() => noticeRef.current?.focus()}
          reset={reset}
        />
      ))}
      {dialog}
    </section>
  )
}
