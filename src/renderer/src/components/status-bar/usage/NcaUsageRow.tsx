import React from 'react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import type { NcaUsageSnapshot, NcaUsedAmount } from '../../../../../shared/agent-usage/nca-usage'
import { formatNcaAmount, ncaSummary } from './use-nca-usage'
import { ProviderDetailsMenu } from './ProviderDetailsMenu'
import { UsageRefreshButton } from './UsageRefreshButton'

function period(value: NcaUsedAmount, t: Translate): string {
  if (value.unit === 'tokens') {
    return value.start && value.end
      ? `${value.start} – ${value.end}`
      : t('statusBar.usage.nca.tokens', 'Tokens used')
  }
  switch (value.period) {
    case 'subscribe_window':
      return t('statusBar.usage.nca.subscription', 'Subscription period')
    case 'day':
      return t('statusBar.usage.nca.today', 'Today')
    case 'week':
      return t('statusBar.usage.nca.week', 'This week')
    case 'month':
      return t('statusBar.usage.nca.month', 'This month')
    default:
      return t('statusBar.usage.nca.period', 'Current period')
  }
}

export function NcaUsageRow({
  snapshot,
  refreshing,
  onRefresh
}: {
  snapshot: NcaUsageSnapshot | undefined
  refreshing: boolean
  onRefresh: () => void
}): React.JSX.Element {
  const locale = useIntlLocale()
  const t = useTranslate()
  const values = snapshot?.amounts ?? []
  const unavailable = !snapshot
    ? '…'
    : snapshot.status === 'signed-out'
      ? t('statusBar.usage.nca.signIn', 'Sign in to NCA')
      : t('statusBar.usage.nca.unavailable', 'Unavailable')
  const ncaLabel = t('auto.lib.agent.catalog.nca_label', 'NCA')
  const title = t('statusBar.usage.nca.title', 'NCA · Current account usage')
  return (
    <ProviderDetailsMenu
      provider={null}
      ariaLabel={title}
      asSubmenu
      triggerContent={
        <div className="flex min-w-0 flex-1 items-center gap-2.5" data-usage-provider="nca">
          <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
            <AgentIcon agent="nca" size={13} />
          </span>
          <span className="flex items-center gap-0.5 text-[13px] font-medium text-foreground">
            {ncaLabel}
            <UsageRefreshButton
              providerName={ncaLabel}
              isRefreshing={refreshing}
              onRefresh={onRefresh}
              stopRowEvents
            />
          </span>
          <span className="ml-auto truncate text-xs text-foreground tabular-nums">
            {ncaSummary(snapshot, locale) || unavailable}
          </span>
        </div>
      }
      topContent={
        <div className="space-y-2.5 p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold">{title}</span>
            {snapshot?.status === 'ok' && (
              <span className="text-2xs text-muted-foreground">
                {t('statusBar.usage.nca.updated', 'Updated')}{' '}
                {new Date(snapshot.updatedAt).toLocaleTimeString(locale, { timeStyle: 'short' })}
              </span>
            )}
          </div>
          {values.length === 0 && <span className="text-muted-foreground">{unavailable}</span>}
          {values.map((v) => (
            <div
              key={v.unit === 'tokens' ? `${v.plan}-tokens` : `${v.plan}-${v.currency}-${v.period}`}
              className="flex items-center justify-between gap-2 border-t border-border/70 pt-2.5"
            >
              <div className="min-w-0">
                <span className="font-medium">
                  {v.plan === 'AP'
                    ? t('statusBar.usage.nca.agentPlan', 'AP · Agent Plan')
                    : t('statusBar.usage.nca.teamPlan', 'TP · Team Plan')}
                </span>
                <div className="text-2xs text-muted-foreground">{period(v, t)}</div>
              </div>
              <span className="shrink-0 text-sm font-semibold tabular-nums">
                {formatNcaAmount(v, locale)}
              </span>
            </div>
          ))}
        </div>
      }
    />
  )
}
