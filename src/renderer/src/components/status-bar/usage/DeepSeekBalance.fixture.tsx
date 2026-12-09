import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { DeepSeekAccountsSection } from '../../settings/accounts/usage/DeepSeekAccountsSection'
import { LOCAL_USAGE_CREDENTIAL_HOST } from '../../settings/accounts/usage/usage-credential-host'
import { ProviderSegment } from './StatusBarProviderSegment'
import { ProviderPanel } from './provider-usage-panel'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const noop = (): void => {}

const deepSeekMultiCurrency: ProviderRateLimits = {
  provider: 'deepseek',
  session: null,
  weekly: null,
  monthly: null,
  prepaidBalance: {
    available: true,
    entries: [
      { currencyCode: 'USD', total: 14.5, granted: 2, toppedUp: 12.5 },
      { currencyCode: 'CNY', total: 88.8, granted: 10, toppedUp: 78.8 }
    ]
  },
  updatedAt: NOW - 45_000,
  error: null,
  status: 'ok'
}

const deepSeekZeroUsd: ProviderRateLimits = {
  ...deepSeekMultiCurrency,
  prepaidBalance: {
    available: true,
    entries: [
      { currencyCode: 'USD', total: 0, granted: 0, toppedUp: 0 },
      { currencyCode: 'CNY', total: 7.25, granted: 0, toppedUp: 7.25 }
    ]
  }
}

const sampleClaude: ProviderRateLimits = {
  provider: 'claude',
  planType: 'max',
  session: {
    usedPercent: 24,
    windowMinutes: 300,
    resetsAt: NOW + 12_000_000,
    resetDescription: null
  },
  weekly: {
    usedPercent: 41,
    windowMinutes: 10_080,
    resetsAt: NOW + 300_000_000,
    resetDescription: null
  },
  updatedAt: NOW - 30_000,
  error: null,
  status: 'ok'
}

export const accountsSection = defineFixture({
  width: 640,
  setup: () => {
    window.api.deepseekCredentials = {
      getStatus: async () => ({
        apiKeyConfigured: true,
        envKeyConfigured: false,
        apiKeyProtection: 'sealed'
      }),
      saveApiKey: async () => ({
        apiKeyConfigured: true,
        envKeyConfigured: false,
        apiKeyProtection: 'sealed'
      }),
      clearApiKey: async () => ({
        apiKeyConfigured: false,
        envKeyConfigured: false,
        apiKeyProtection: null
      })
    }
  },
  render: () => (
    <div className="p-6">
      <DeepSeekAccountsSection
        host={LOCAL_USAGE_CREDENTIAL_HOST}
        hostNamed={false}
        deepseekRateLimits={deepSeekMultiCurrency}
      />
    </div>
  )
})

export const statusBarAndDetails = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="verbose" />
        <ProviderSegment p={deepSeekMultiCurrency} display="used" mode="verbose" />
      </div>
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="compact" />
        <ProviderSegment p={deepSeekMultiCurrency} display="used" mode="compact" />
      </div>
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={deepSeekZeroUsd} display="used" mode="verbose" />
        <ProviderSegment p={deepSeekZeroUsd} display="used" mode="compact" />
      </div>
      <div className="w-[300px] rounded-lg border border-border bg-popover p-3.5 shadow-sm">
        <ProviderPanel p={deepSeekZeroUsd} />
      </div>
    </div>
  )
})

export const usageRoster = defineFixture({
  width: 460,
  render: () => (
    <div className="p-4">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <span className="sr-only">Usage</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-[420px]" variant="picker">
          <UsageRosterPanel
            providers={[sampleClaude, deepSeekZeroUsd]}
            display="used"
            statusBarUsageMode="verbose"
            onStatusBarUsageModeChange={noop}
            isRefreshing={false}
            onRefresh={noop}
            onOpenProvider={noop}
            onSignIn={noop}
            canSignIn={() => false}
            onManageAccounts={noop}
            onUsageDetails={noop}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
})
