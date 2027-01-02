import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { RadiusAccountsSection } from '../../settings/accounts/usage/RadiusAccountsSection'
import { LOCAL_USAGE_CREDENTIAL_HOST } from '../../settings/accounts/usage/usage-credential-host'
import { ProviderSegment } from './StatusBarProviderSegment'
import { ProviderPanel } from './provider-usage-panel'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const noop = (): void => {}

const radiusPrepaid: ProviderRateLimits = {
  provider: 'radius',
  session: null,
  weekly: null,
  monthly: {
    usedPercent: 62.5,
    windowMinutes: 43_200,
    resetsAt: NOW + 12 * 86_400_000,
    resetDescription: null
  },
  buckets: [
    {
      id: 'bdg_plan:five_hours',
      name: 'Team plan',
      group: 'Team plan',
      usedPercent: 80,
      windowMinutes: 300,
      resetsAt: NOW + 4 * 3_600_000,
      resetDescription: null
    },
    {
      id: 'bdg_plan:week',
      name: 'Team plan',
      group: 'Team plan',
      usedPercent: 25,
      windowMinutes: 10_080,
      resetsAt: NOW + 5 * 86_400_000,
      resetDescription: null
    }
  ],
  extraUsage: {
    enabled: true,
    disabledReason: null,
    resetsAt: null,
    unit: 'currency',
    balance: null,
    currencyCode: 'USD',
    spent: 4.6,
    spendLimit: null,
    spentPercent: null
  },
  prepaidBalance: {
    available: true,
    entries: [{ currencyCode: 'USD', total: 31.5, granted: 0, toppedUp: 0 }]
  },
  updatedAt: NOW - 45_000,
  error: null,
  status: 'ok',
  usageMetadata: { source: 'web', credentialSource: 'pi-auth', radiusPlanOverflow: false }
}

const radiusSignIn: ProviderRateLimits = {
  provider: 'radius',
  session: null,
  weekly: null,
  monthly: null,
  prepaidBalance: null,
  updatedAt: NOW - 60_000,
  error: 'Sign in to Radius in Pi',
  status: 'unavailable',
  usageMetadata: { source: 'web', failureKind: 'missing-credentials' }
}

export const accountsSection = defineFixture({
  width: 640,
  render: () => (
    <div className="space-y-4 p-6">
      <RadiusAccountsSection
        host={LOCAL_USAGE_CREDENTIAL_HOST}
        radiusRateLimits={radiusPrepaid}
      />
      <RadiusAccountsSection
        host={LOCAL_USAGE_CREDENTIAL_HOST}
        radiusRateLimits={radiusSignIn}
      />
    </div>
  )
})

export const statusBarAndDetails = defineFixture({
  width: 520,
  render: () => (
    <div className="space-y-4 p-4">
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={radiusPrepaid} display="used" mode="verbose" />
      </div>
      <div className="flex items-center gap-4 whitespace-nowrap rounded border border-border bg-[var(--bg-titlebar,var(--card))] px-3 py-1.5 text-[11px]">
        <ProviderSegment p={radiusSignIn} display="used" mode="verbose" />
      </div>
      <div className="flex w-[340px] gap-4">
        <div className="rounded-lg border border-border bg-popover p-3.5">
          <ProviderPanel p={radiusPrepaid} />
        </div>
        <div className="rounded-lg border border-border bg-popover p-3.5">
          <ProviderPanel p={radiusSignIn} />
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
            providers={[radiusPrepaid]}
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
