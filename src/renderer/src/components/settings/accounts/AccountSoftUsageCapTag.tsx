import { isAccountAtSoftUsageCap } from '#shared/agent-accounts/next-account-in-order'
import type { OrderedAccountProvider } from '#shared/agent-accounts/provider-account-order'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { AccountSoftUsageCap } from '#shared/settings/soft-usage-caps'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { Badge } from '../../ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { AccountCardTag } from './account-card'
import type { AccountsPaneSectionModel } from './accounts-pane-types'

function formatSoftUsageCapSummary(
  cap: AccountSoftUsageCap | undefined,
  t: Translate = translate
): string | null {
  if (!cap) {
    return null
  }
  const hasSession = cap.sessionPercent !== undefined
  const hasWeekly = cap.weeklyPercent !== undefined
  if (hasSession && hasWeekly) {
    return t('accounts.softCap.summaryBoth', '5h {{session}}% · Weekly {{weekly}}%', {
      session: cap.sessionPercent,
      weekly: cap.weeklyPercent
    })
  }
  if (hasSession) {
    return t('accounts.softCap.summarySession', '5h {{session}}%', {
      session: cap.sessionPercent
    })
  }
  if (hasWeekly) {
    return t('accounts.softCap.summaryWeekly', 'Weekly {{weekly}}%', {
      weekly: cap.weeklyPercent
    })
  }
  return null
}

export function AccountSoftUsageCapTag({
  cap,
  reading,
  onEdit,
  t = translate
}: {
  cap: AccountSoftUsageCap | undefined
  reading: ProviderRateLimits | null | undefined
  onEdit?: () => void
  t?: Translate
}): React.JSX.Element | null {
  const summary = formatSoftUsageCapSummary(cap, t)
  if (!summary) {
    return null
  }
  const atCap = isAccountAtSoftUsageCap(reading, cap)
  const label = atCap
    ? t('accounts.softCap.atCapBadge', 'Soft cap reached')
    : t('accounts.softCap.capTag', 'Cap {{summary}}', { summary })
  const tooltipText = atCap
    ? t('accounts.softCap.atCapTooltip', 'Reached soft usage cap ({{summary}})', { summary })
    : t('accounts.softCap.capTooltip', 'Soft usage cap: {{summary}}', { summary })

  const badge = (
    <Badge
      variant={atCap ? 'compactWarning' : 'accountRuntimeTag'}
      className={atCap ? 'h-4 shrink-0' : 'shrink-0'}
    >
      <span className="truncate">{label}</span>
    </Badge>
  )

  if (!onEdit) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">{badge}</span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {tooltipText}
        </TooltipContent>
      </Tooltip>
    )
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex shrink-0 cursor-pointer rounded focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={tooltipText}
          onClick={(event) => {
            event.stopPropagation()
            onEdit()
          }}
        >
          {badge}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltipText}
      </TooltipContent>
    </Tooltip>
  )
}

export function AccountSoftUsageCapInfoLine({
  cap,
  t = translate
}: {
  cap: AccountSoftUsageCap | undefined
  t?: Translate
}): React.JSX.Element | null {
  const summary = formatSoftUsageCapSummary(cap, t)
  if (!summary) {
    return null
  }
  return (
    <div className="text-muted-foreground">
      {t('accounts.softCap.detailsLine', 'Soft usage cap: {{summary}}', { summary })}
    </div>
  )
}

export function buildAccountRowSoftCapControls({
  provider,
  accountId,
  menuLabel,
  runtime,
  runtimeLabel,
  reading,
  disabled,
  model,
  t
}: {
  provider: OrderedAccountProvider
  accountId: string
  menuLabel: string
  runtime: 'host' | 'wsl'
  runtimeLabel: string
  reading: ProviderRateLimits | null | undefined
  disabled: boolean
  model: AccountsPaneSectionModel
  t: Translate
}) {
  const control = runtime === 'host' ? model.softUsageCaps : undefined
  const cap = control?.get(provider, accountId)
  const openEdit =
    control && model.setSoftUsageCapTarget
      ? () =>
          model.setSoftUsageCapTarget?.({
            provider,
            id: accountId,
            label: menuLabel,
            cap
          })
      : undefined
  const tags =
    runtime === 'wsl' || cap ? (
      <>
        {runtime === 'wsl' ? <AccountCardTag>{runtimeLabel}</AccountCardTag> : null}
        <AccountSoftUsageCapTag cap={cap} reading={reading} t={t} onEdit={openEdit} />
      </>
    ) : undefined
  const menu = openEdit ? { hasCap: cap !== undefined, disabled, onEdit: openEdit } : undefined
  return { cap, tags, menu }
}
