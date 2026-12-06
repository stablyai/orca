import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { QwenTokenPlanCredentialsStatus } from '../../../../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { QwenTokenPlanAccountsSection } from '../../settings/accounts/usage/QwenTokenPlanAccountsSection'
import { LOCAL_USAGE_CREDENTIAL_HOST } from '../../settings/accounts/usage/usage-credential-host'
import { ProviderSegment } from './StatusBarProviderSegment'
import { ProviderPanel } from './provider-usage-panel'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const noop = (): void => {}

// Seeded numbers only; nothing here comes from a real account.
const qwenTokenPlanOk: ProviderRateLimits = {
  provider: 'qwen-token-plan',
  session: null,
  weekly: null,
  monthly: {
    usedPercent: 37,
    windowMinutes: 43_200,
    resetsAt: NOW + 12 * 86_400_000,
    resetDescription: null
  },
  creditUsage: { used: 3_700, total: 10_000 },
  planType: 'solo_plus',
  updatedAt: NOW - 45_000,
  error: null,
  status: 'ok'
}

const qwenTokenPlanSignedOut: ProviderRateLimits = {
  provider: 'qwen-token-plan',
  session: null,
  weekly: null,
  monthly: null,
  creditUsage: null,
  updatedAt: NOW - 45_000,
  error:
    'QwenCloud session expired. Sign in at home.qwencloud.com and paste a fresh Cookie header.',
  status: 'error',
  usageMetadata: { source: 'web', failureKind: 'stale-token', credentialSource: 'cookie' }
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

function seedCredentials(configured: boolean): () => void {
  const status: QwenTokenPlanCredentialsStatus = {
    cookieConfigured: configured,
    cookieProtection: configured ? 'sealed' : null
  }
  return () => {
    window.api.qwenTokenPlanCredentials = {
      getStatus: async () => status,
      saveCookie: async () => ({ cookieConfigured: true, cookieProtection: 'sealed' }),
      clearCookie: async () => ({ cookieConfigured: false, cookieProtection: null })
    }
  }
}

export const accountsSectionBefore = defineFixture({
  width: 640,
  setup: seedCredentials(false),
  render: () => (
    <div className="p-6">
      <QwenTokenPlanAccountsSection host={LOCAL_USAGE_CREDENTIAL_HOST} />
    </div>
  )
})

export const accountsSection = defineFixture({
  width: 640,
  store: { rateLimits: createEmptyRateLimitState({ qwenTokenPlan: qwenTokenPlanOk }) },
  setup: seedCredentials(true),
  render: () => (
    <div className="p-6">
      <QwenTokenPlanAccountsSection host={LOCAL_USAGE_CREDENTIAL_HOST} />
    </div>
  )
})

export const accountsSectionSignedOut = defineFixture({
  width: 640,
  store: {
    rateLimits: createEmptyRateLimitState({ qwenTokenPlan: qwenTokenPlanSignedOut })
  },
  setup: seedCredentials(true),
  render: () => (
    <div className="p-6">
      <QwenTokenPlanAccountsSection host={LOCAL_USAGE_CREDENTIAL_HOST} />
    </div>
  )
})

export const statusBarBefore = defineFixture({
  width: 520,
  render: () => (
    <div className="p-4">
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="verbose" />
      </div>
    </div>
  )
})

export const statusBarAndDetails = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="verbose" />
        <ProviderSegment p={qwenTokenPlanOk} display="used" mode="verbose" />
      </div>
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="compact" />
        <ProviderSegment p={qwenTokenPlanOk} display="used" mode="compact" />
      </div>
      <div className="flex gap-4">
        <div className="w-[300px] rounded-lg border border-border bg-popover p-3.5 shadow-sm">
          <ProviderPanel p={qwenTokenPlanOk} />
        </div>
        <div className="w-[300px] rounded-lg border border-border bg-popover p-3.5 shadow-sm">
          <ProviderPanel p={qwenTokenPlanSignedOut} />
        </div>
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
            providers={[sampleClaude, qwenTokenPlanOk]}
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
