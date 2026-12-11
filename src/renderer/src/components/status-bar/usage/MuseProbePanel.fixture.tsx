import { RefreshCw } from 'lucide-react'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderPanel } from './provider-usage-panel'

const NOW = Date.now()
const HOUR = 60 * 60_000

const STALE_MUSE: ProviderRateLimits = {
  provider: 'muse',
  planType: 'Pro',
  session: {
    usedPercent: 24,
    windowMinutes: 300,
    resetsAt: NOW + 2 * HOUR,
    resetDescription: null
  },
  weekly: {
    usedPercent: 45,
    windowMinutes: 10_080,
    resetsAt: NOW + 3 * 24 * HOUR,
    resetDescription: null
  },
  updatedAt: NOW - 60_000,
  error: null,
  status: 'ok',
  usageMetadata: {
    source: 'cli',
    attemptedSources: ['cli'],
    probeMode: 'passive',
    observedAtMs: NOW - 3 * HOUR,
    stale: true
  }
}

const PROBED_MUSE: ProviderRateLimits = {
  provider: 'muse',
  planType: 'Pro',
  session: {
    usedPercent: 25,
    windowMinutes: 300,
    resetsAt: NOW + 4 * HOUR,
    resetDescription: null
  },
  weekly: {
    usedPercent: 45,
    windowMinutes: 10_080,
    resetsAt: NOW + 3 * 24 * HOUR,
    resetDescription: null
  },
  updatedAt: NOW - 15_000,
  error: null,
  status: 'ok',
  usageMetadata: {
    source: 'cli',
    attemptedSources: ['cli'],
    probeMode: 'active-probe',
    observedAtMs: NOW - 15_000,
    stale: false
  }
}

const REFRESH_ICON = (
  <button
    type="button"
    aria-label="Refresh Muse usage"
    className="inline-flex size-4 items-center justify-center rounded text-muted-foreground hover:text-foreground"
  >
    <RefreshCw className="size-3" />
  </button>
)

export const staleAndProbed = defineFixture({
  width: 620,
  setup: () => {
    setRendererUiLanguage('en')
  },
  render: () => (
    <div className="grid grid-cols-2 gap-4 bg-background p-4">
      <div className="rounded-lg border border-border bg-popover p-3">
        <ProviderPanel p={STALE_MUSE} usagePercentageDisplay="used" refreshButton={REFRESH_ICON} />
      </div>
      <div className="rounded-lg border border-border bg-popover p-3">
        <ProviderPanel p={PROBED_MUSE} usagePercentageDisplay="used" refreshButton={REFRESH_ICON} />
      </div>
    </div>
  )
})
