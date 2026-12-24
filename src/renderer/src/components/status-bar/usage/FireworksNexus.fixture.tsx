import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { FireworksNexusStatus } from '../../../../../shared/agent-accounts/usage-credentials/fireworks-nexus-status'
import { FireworksNexusAccountsSection } from '../../settings/accounts/usage/FireworksNexusAccountsSection'
import { LOCAL_USAGE_CREDENTIAL_HOST } from '../../settings/accounts/usage/usage-credential-host'
import { ProviderSegment } from './StatusBarProviderSegment'
import { ProviderPanel } from './provider-usage-panel'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const noop = (): void => {}

const nexusStatus: FireworksNexusStatus = {
  cliAvailable: true,
  signedIn: true,
  email: 'dev@example.com',
  accountId: 'acct',
  keyExpiresAt: '2027-01-05T00:00:00.000Z',
  harnesses: [
    { id: 'claude', enabled: true, installed: true },
    { id: 'codex', enabled: true, installed: true },
    { id: 'pi', enabled: false, installed: true },
    { id: 'cursor', enabled: false, installed: true }
  ],
  creditStanding: null,
  error: null
}

const nexusUsage: ProviderRateLimits = {
  provider: 'fireworks-nexus',
  session: { usedPercent: 12, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  monthly: { usedPercent: 18.28, windowMinutes: 43_200, resetsAt: null, resetDescription: null },
  updatedAt: NOW - 45_000,
  error: null,
  status: 'ok'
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
    window.api.fireworksNexusStatus = {
      getStatus: async () => nexusStatus
    }
  },
  render: () => (
    <div className="p-6">
      <FireworksNexusAccountsSection
        host={LOCAL_USAGE_CREDENTIAL_HOST}
        hostNamed={false}
        fireworksNexusRateLimits={nexusUsage}
      />
    </div>
  )
})

export const accountsSectionSignedOut = defineFixture({
  width: 640,
  setup: () => {
    window.api.fireworksNexusStatus = {
      getStatus: async () => ({
        ...nexusStatus,
        signedIn: false,
        email: null,
        accountId: null,
        keyExpiresAt: null,
        harnesses: [],
        error: 'Sign in to Fireworks Nexus with `nexus login` to track plan usage.'
      })
    }
  },
  render: () => (
    <div className="p-6">
      <FireworksNexusAccountsSection
        host={LOCAL_USAGE_CREDENTIAL_HOST}
        hostNamed={false}
        fireworksNexusRateLimits={null}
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
        <ProviderSegment p={nexusUsage} display="used" mode="verbose" />
      </div>
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="compact" />
        <ProviderSegment p={nexusUsage} display="used" mode="compact" />
      </div>
      <div className="w-[300px] rounded-lg border border-border bg-popover p-3.5 shadow-sm">
        <ProviderPanel p={nexusUsage} />
      </div>
    </div>
  )
})

export const beforeStatusBar = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="verbose" />
      </div>
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={sampleClaude} display="used" mode="compact" />
      </div>
    </div>
  )
})

export const beforeUsageRoster = defineFixture({
  width: 460,
  render: () => (
    <div className="p-4">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild>
          <span className="sr-only">Usage</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-[420px]" variant="picker">
          <UsageRosterPanel
            providers={[sampleClaude]}
            display="used"
            statusBarUsageMode="verbose"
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
            providers={[sampleClaude, nexusUsage]}
            display="used"
            statusBarUsageMode="verbose"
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
