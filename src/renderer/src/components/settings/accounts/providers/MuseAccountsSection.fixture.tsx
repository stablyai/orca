import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { DEFAULT_MUSE_QUOTA_PROBE_SETTINGS } from '../../../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import type { ProviderRateLimits } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { MuseAccountsSection } from './MuseAccountsSection'

const NOW = Date.now()
const HOUR = 60 * 60_000

const STALE_PASSIVE_LIMITS: ProviderRateLimits = {
  provider: 'muse',
  planType: 'Pro',
  session: {
    usedPercent: 18,
    windowMinutes: 300,
    resetsAt: NOW + 2 * HOUR,
    resetDescription: null
  },
  weekly: {
    usedPercent: 42,
    windowMinutes: 10_080,
    resetsAt: NOW + 4 * 24 * HOUR,
    resetDescription: null
  },
  updatedAt: NOW - 30_000,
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

const ACTIVE_PROBE_LIMITS: ProviderRateLimits = {
  provider: 'muse',
  planType: 'Pro',
  session: {
    usedPercent: 19,
    windowMinutes: 300,
    resetsAt: NOW + 4 * HOUR,
    resetDescription: null
  },
  weekly: {
    usedPercent: 42,
    windowMinutes: 10_080,
    resetsAt: NOW + 4 * 24 * HOUR,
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

export const defaultDisabledStale = defineFixture({
  width: 680,
  setup: () => {
    setRendererUiLanguage('en')
  },
  render: () => (
    <div className="settings-view-shell p-6">
      <MuseAccountsSection
        settings={getDefaultSettings('/Users/test')}
        updateSettingsOrThrow={() => {}}
        scopeEnvironmentId={null}
        museRateLimits={STALE_PASSIVE_LIMITS}
      />
    </div>
  )
})

export const optInEnabledProbed = defineFixture({
  width: 680,
  setup: () => {
    setRendererUiLanguage('en')
  },
  render: () => {
    const defaults = getDefaultSettings('/Users/test')
    return (
      <div className="settings-view-shell p-6">
        <MuseAccountsSection
          settings={{
            ...defaults,
            museQuotaProbe: {
              ...DEFAULT_MUSE_QUOTA_PROBE_SETTINGS,
              enabled: true
            }
          }}
          updateSettingsOrThrow={() => {}}
          scopeEnvironmentId={null}
          museRateLimits={ACTIVE_PROBE_LIMITS}
        />
      </div>
    )
  }
})
