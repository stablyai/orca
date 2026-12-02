import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { StatusBarUsageArea } from './StatusBarUsageArea'
import { previewUsageController } from './status-bar-usage-area-preview'

const COPILOT: ProviderRateLimits = {
  provider: 'copilot',
  status: 'ok',
  session: null,
  weekly: null,
  updatedAt: Date.now(),
  error: null,
  buckets: [
    {
      name: 'AIC',
      usedPercent: 12,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    },
    {
      name: 'Chat',
      usedPercent: 40,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    },
    {
      name: 'Completions',
      usedPercent: 55,
      windowMinutes: 43_200,
      resetsAt: null,
      resetDescription: null
    }
  ]
}

export const copilotOnly = defineFixture({
  width: 420,
  store: {
    settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en', theme: 'dark' },
    statusBarUsageFormat: { template: '' },
    usagePercentageDisplay: 'used'
  },
  render: () => (
    <div className="bg-background px-2 text-foreground">
      <StatusBarUsageArea controller={previewUsageController([COPILOT], 'used')} />
    </div>
  )
})
