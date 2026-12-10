import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderPanel } from './provider-usage-panel'
import { ProviderSegment } from './StatusBarProviderSegment'

const NOW = Date.now()
const RESET_IN_12D = NOW + 12 * 24 * 60 * 60_000

const KIRO_MONTHLY: ProviderRateLimits = {
  provider: 'kiro',
  session: null,
  weekly: null,
  monthly: {
    usedPercent: 42.5,
    windowMinutes: 43_200,
    resetsAt: RESET_IN_12D,
    resetDescription: null,
    usedAmount: 850,
    limitAmount: 2000,
    unit: 'credits'
  },
  extraUsage: {
    unit: 'credits',
    enabled: true,
    disabledReason: null,
    resetsAt: RESET_IN_12D,
    balance: 500,
    unlimited: false
  },
  planType: 'KIRO PRO+',
  updatedAt: NOW - 60_000,
  error: null,
  status: 'ok',
  usageMetadata: { source: 'oauth', credentialSource: 'kiro-cli' }
}

const KIRO_EXPIRED: ProviderRateLimits = {
  ...KIRO_MONTHLY,
  status: 'error',
  error: 'Kiro CLI sign-in expired. Run kiro-cli on the computer running Orca, then retry usage.',
  usageMetadata: {
    source: 'oauth',
    credentialSource: 'kiro-cli',
    failureKind: 'delegated-refresh-required'
  }
}

export const monthly = defineFixture({
  width: 340,
  render: () => (
    <div className="space-y-4 bg-background p-4 text-foreground">
      <div className="flex items-center gap-3 rounded-md border border-border bg-muted/40 px-2.5 py-1 text-xs">
        <ProviderSegment p={KIRO_MONTHLY} display="used" mode="verbose" />
        <ProviderSegment p={KIRO_MONTHLY} display="used" mode="compact" />
      </div>
      <div className="rounded-lg border border-border bg-popover p-3 shadow-sm">
        <ProviderPanel p={KIRO_MONTHLY} usagePercentageDisplay="used" />
      </div>
    </div>
  )
})

export const expired = defineFixture({
  width: 340,
  render: () => (
    <div className="space-y-4 bg-background p-4 text-foreground">
      <div className="rounded-lg border border-border bg-popover p-3 shadow-sm">
        <ProviderPanel p={KIRO_EXPIRED} usagePercentageDisplay="used" />
      </div>
    </div>
  )
})
