import React from 'react'
import { Card } from '@/components/ui/card'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getProviderDisplayName } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { ProviderIcon } from '../usage/provider-usage-labels'
import { ProviderPanel } from '../usage/provider-usage-panel'
import { UsageDisplayToggle } from '../usage/usage-meter'
import { hidesUsageMeterControls, useUsageUpdatedLabel } from './ProviderUsageHeader'

export function ProviderIdentityCard({
  p,
  accountLabel,
  footer,
  statusContent,
  usagePercentageDisplay
}: {
  p: ProviderRateLimits
  accountLabel?: string
  statusContent?: React.ReactNode
  footer?: React.ReactNode
  usagePercentageDisplay: UsagePercentageDisplay
}): React.JSX.Element {
  const providerName = getProviderDisplayName(p.provider)
  const updatedLabel = useUsageUpdatedLabel(p)
  const hideMeterControls = hidesUsageMeterControls(p)
  return (
    <div className="w-full space-y-2 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex shrink-0 items-center gap-1.5 text-sm font-medium">
          <ProviderIcon provider={p.provider} />
          {providerName}
        </div>
        <span className="min-w-0 truncate text-muted-foreground" hidden={hideMeterControls}>
          {updatedLabel}
        </span>
      </div>
      <Card size="sm">
        <div className="space-y-3 px-2.5">
          <div className="flex items-center justify-between gap-2">
            {/* min-h-5: an unknown owner's empty name keeps the line, so the card doesn't move when it arrives. */}
            <div className="min-h-5 min-w-0 truncate text-sm font-medium" title={accountLabel}>
              {accountLabel}
            </div>
            {hideMeterControls ? null : <UsageDisplayToggle />}
          </div>
          {statusContent ?? (
            <ProviderPanel
              p={p}
              embedded
              showResetCredits={false}
              usagePercentageDisplay={usagePercentageDisplay}
            />
          )}
          {footer}
        </div>
      </Card>
    </div>
  )
}
