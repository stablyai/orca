import React from 'react'
import { Card } from '@/components/ui/card'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { formatTimeAgo, ProviderIcon, ProviderPanel } from '../usage/provider-usage-panel'
import { UsageRefreshButton } from '../usage/UsageRefreshButton'
import { formatApiSpendChipTitle } from '../usage/usage-chip-title'
import { UsageDisplayToggle } from '../usage/usage-meter'

export function ProviderIdentityCard({
  p,
  accountLabel,
  footer,
  usageSignInHint,
  statusContent,
  usagePercentageDisplay,
  onRefresh,
  isRefreshing = false,
  inMenu = false
}: {
  p: ProviderRateLimits
  accountLabel?: string
  statusContent?: React.ReactNode
  footer?: React.ReactNode
  usageSignInHint?: string
  usagePercentageDisplay: UsagePercentageDisplay
  onRefresh?: () => void
  isRefreshing?: boolean
  /** Inside a dropdown, the Used/Left toggle must be a menu item to stay keyboard reachable. */
  inMenu?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const providerName = getProviderDisplayName(p.provider)
  // A billing source has no meters to flip between used and left, and no reading time.
  const billingSource = Boolean(p.usageMetadata?.chatBilledMethod)
  const spend =
    !usageSignInHint && p.usageMetadata?.apiKeyBilling && !p.usageMetadata.unverifiableOwner
      ? p.apiSpend
      : null
  const tokenReading = spend ? (
    <div className="space-y-1" title={formatApiSpendChipTitle(p, spend, t, locale)}>
      <div className="flex items-baseline justify-between gap-2">
        <span>{t('accounts.apiSpend.tokensToday', 'Tokens today')}</span>
        <span className="font-medium tabular-nums">{spend.tokens.toLocaleString(locale)}</span>
      </div>
      <div className="text-2xs text-muted-foreground">
        {t('accounts.apiSpend.scope', 'All {{provider}} accounts on this host', {
          provider: providerName
        })}
      </div>
    </div>
  ) : null
  return (
    <div className="w-full space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <ProviderIcon provider={p.provider} />
          {providerName}
        </div>
        <div className="flex shrink-0 items-center gap-1 text-muted-foreground">
          <span hidden={billingSource}>
            {isRefreshing
              ? t('auto.components.status.bar.UsageRosterPanel.refreshing', 'Refreshing…')
              : p.updatedAt
                ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
                    time: formatTimeAgo(p.updatedAt, t)
                  })
                : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')}
          </span>
          {onRefresh ? (
            <UsageRefreshButton
              providerName={providerName}
              isRefreshing={isRefreshing}
              onRefresh={onRefresh}
            />
          ) : null}
        </div>
      </div>
      <Card size="sm">
        <div className="space-y-3 px-2.5">
          <div className="flex items-center justify-between gap-2">
            {/* min-h-5: an unknown owner's empty name keeps the line, so the card doesn't move when it arrives. */}
            <div className="min-h-5 min-w-0 truncate text-sm font-medium" title={accountLabel}>
              {accountLabel}
            </div>
            {usageSignInHint || billingSource || spend ? null : (
              <UsageDisplayToggle asMenuItem={inMenu} />
            )}
          </div>
          {statusContent ?? tokenReading ?? (
            <ProviderPanel
              p={p}
              embedded
              showResetCredits={false}
              usageSignInHint={usageSignInHint}
              usagePercentageDisplay={usagePercentageDisplay}
              className={isRefreshing ? 'animate-pulse motion-reduce:animate-none' : undefined}
            />
          )}
          {footer}
        </div>
      </Card>
    </div>
  )
}
