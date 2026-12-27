import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const noop = (): void => {}

const codebuddyCreditsOnly: ProviderRateLimits = {
  provider: 'codebuddy',
  session: null,
  weekly: null,
  updatedAt: NOW - 45_000,
  error: null,
  status: 'ok',
  extraUsage: {
    unit: 'credits',
    balance: 779.21,
    unlimited: false,
    enabled: true,
    disabledReason: null,
    resetsAt: null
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

const codebuddyLapsedLogin: ProviderRateLimits = {
  ...codebuddyCreditsOnly,
  error:
    'CodeBuddy session expired — run codebuddy on the computer running Orca, then retry usage.',
  status: 'error',
  usageMetadata: { failureKind: 'delegated-refresh-required', authProvenance: 'host' }
}

function Roster({
  mode,
  providers
}: {
  mode: 'verbose' | 'compact'
  providers: ProviderRateLimits[]
}) {
  return (
    <DropdownMenu open modal={false}>
      <DropdownMenuTrigger asChild>
        <span className="sr-only">Usage</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-[420px]" variant="picker">
        <UsageRosterPanel
          providers={providers}
          display="used"
          statusBarUsageMode={mode}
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
  )
}

export const verbose = defineFixture({
  width: 460,
  render: () => <Roster mode="verbose" providers={[sampleClaude, codebuddyCreditsOnly]} />
})

export const compact = defineFixture({
  width: 460,
  render: () => <Roster mode="compact" providers={[sampleClaude, codebuddyCreditsOnly]} />
})

export const errorKeepsBalance = defineFixture({
  width: 460,
  render: () => <Roster mode="verbose" providers={[sampleClaude, codebuddyLapsedLogin]} />
})
