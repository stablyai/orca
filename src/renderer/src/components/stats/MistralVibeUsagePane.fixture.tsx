import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { MistralVibeUsageView } from './MistralVibeUsagePane'
import { ProviderSegment } from '../status-bar/usage/StatusBarProviderSegment'
import { ProviderPanel } from '../status-bar/usage/provider-usage-panel'

const reading: ProviderRateLimits = {
  provider: 'mistral-vibe',
  session: null,
  weekly: null,
  monthly: {
    usedPercent: 34,
    windowMinutes: 43200,
    resetsAt: Date.now() + 10 * 86400000,
    resetDescription: null
  },
  planType: 'Pro',
  status: 'ok',
  error: null,
  updatedAt: Date.now()
}
const noop = (): void => {}

export const monthlyAllowance = defineFixture({
  width: 720,
  render: () => (
    <div className="space-y-5 bg-background p-8">
      <MistralVibeUsageView
        configured
        reading={reading}
        pending={false}
        error={null}
        onRefresh={noop}
        onAccounts={noop}
      />
      <div className="flex items-center gap-6 border border-border bg-card px-3 py-2 text-2xs">
        <ProviderSegment p={reading} display="used" mode="verbose" />
        <ProviderSegment p={reading} display="used" mode="compact" />
      </div>
      <div className="w-80 rounded-lg border border-border bg-popover p-4">
        <ProviderPanel p={reading} />
      </div>
    </div>
  )
})

export const apiBilling = defineFixture({
  width: 720,
  render: () => (
    <div className="bg-background p-8">
      <MistralVibeUsageView
        configured
        reading={{
          ...reading,
          monthly: null,
          status: 'unavailable',
          planType: 'API',
          error:
            'This Mistral account uses API billing. Vibe does not report a subscription allowance.'
        }}
        pending={false}
        error={null}
        onRefresh={noop}
        onAccounts={noop}
      />
    </div>
  )
})

export const configuredWithoutReading = defineFixture({
  width: 720,
  render: () => (
    <MistralVibeUsageView
      configured
      reading={null}
      pending={false}
      error={null}
      onRefresh={noop}
      onAccounts={noop}
    />
  )
})
