import { ProviderIdentityCard } from '../accounts/ProviderIdentityCard'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type {
  ProviderApiSpend,
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageRosterPanel } from './UsageRosterPanel'

const NOW = Date.now()
const HOUR = 60 * 60_000
const noop = (): void => {}

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs, resetDescription: null }
}

const CLAUDE_SUBSCRIPTION: ProviderRateLimits = {
  provider: 'claude',
  session: win(64, 300, 3 * HOUR),
  weekly: win(22, 10_080, 96 * HOUR),
  updatedAt: NOW - 30_000,
  error: null,
  status: 'ok'
}

// Seeded fake API-key readings; none come from real logs.
function apiKey(
  provider: ProviderRateLimits['provider'],
  spend: Partial<ProviderApiSpend>
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 30_000,
    error: 'Usage is unavailable for this API key login',
    status: provider === 'claude' ? 'error' : 'unavailable',
    usageMetadata: { failureKind: 'usage-unavailable', apiKeyBilling: true },
    apiSpend: {
      day: '2026-12-10',
      costUsd: null,
      partlyUnpriced: false,
      tokens: 0,
      pricesKnown: true,
      ...spend
    }
  }
}

const ROWS: { label: string; providers: ProviderRateLimits[] }[] = [
  { label: 'Claude priced', providers: [apiKey('claude', { costUsd: 4.2, tokens: 1_234_000 })] },
  {
    label: 'Claude partly',
    providers: [apiKey('claude', { costUsd: 4.2, partlyUnpriced: true, tokens: 1_234_000 })]
  },
  { label: 'Claude unpriced', providers: [apiKey('claude', { tokens: 1_234_000 })] },
  { label: 'Codex priced', providers: [apiKey('codex', { costUsd: 1.8, tokens: 2_600_000 })] },
  { label: 'Muse tokens', providers: [apiKey('muse', { tokens: 2_600_000, pricesKnown: false })] },
  {
    label: 'OpenCode priced',
    providers: [apiKey('opencode-go', { costUsd: 2.75, tokens: 840_000 })]
  },
  { label: 'Nothing today', providers: [apiKey('claude', {})] },
  {
    label: 'Sub + Codex key',
    providers: [CLAUDE_SUBSCRIPTION, apiKey('codex', { costUsd: 1234.5, tokens: 98_000_000 })]
  }
]

function chipsFixture(mode: StatusBarUsageMode) {
  return defineFixture({
    width: 720,
    render: () => (
      <div className="flex flex-col gap-2 bg-background p-3 text-xs">
        {ROWS.flatMap((row) =>
          [false, true].map((compact) => (
            <div
              key={`${row.label}-${compact}`}
              className="flex items-center gap-3 whitespace-nowrap rounded border border-border px-2 py-1"
            >
              <span className="w-40 shrink-0 text-muted-foreground">{`${row.label} · ${compact ? 'narrow' : 'normal'}`}</span>
              {row.providers.map((p) => (
                <ProviderSegment
                  key={p.provider}
                  p={p}
                  compact={compact}
                  display="used"
                  mode={mode}
                />
              ))}
            </div>
          ))
        )}
      </div>
    )
  })
}

const ROSTER: ProviderRateLimits[] = [
  apiKey('claude', { costUsd: 4.2, partlyUnpriced: true, tokens: 1_234_000 }),
  { ...CLAUDE_SUBSCRIPTION, provider: 'codex' },
  apiKey('muse', { tokens: 2_600_000, pricesKnown: false }),
  apiKey('opencode-go', { costUsd: 2.75, tokens: 840_000 })
]

function rosterFixture(mode: StatusBarUsageMode) {
  return defineFixture({
    width: 480,
    store: { usagePercentageDisplay: 'used', statusBarUsageMode: mode },
    render: () => (
      <div className="flex h-[360px] flex-col bg-background p-3">
        <DropdownMenu defaultOpen modal={false}>
          <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
          <DropdownMenuContent align="start" variant="picker" className="w-[440px]">
            <UsageRosterPanel
              providers={ROSTER}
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
      </div>
    )
  })
}

export const chipsDetailed = chipsFixture('verbose')
export const chipsCompact = chipsFixture('compact')
export const rosterDetailed = rosterFixture('verbose')
export const rosterCompact = rosterFixture('compact')

export const accountCards = defineFixture({
  setup: () => {
    localStorage.setItem(
      'orca:api-token-reference:codex',
      JSON.stringify({ base: 2_000_000, multiplier: 2 })
    )
    localStorage.setItem(
      'orca:api-token-reference:claude',
      JSON.stringify({ base: 800_000, multiplier: 1 })
    )
  },
  width: 360,
  render: () => (
    <div className="space-y-4 bg-background p-3">
      <ProviderIdentityCard
        p={apiKey('codex', { costUsd: 1.8, tokens: 2_643_721 })}
        accountLabel="System default"
        usagePercentageDisplay="used"
      />
      <ProviderIdentityCard
        p={apiKey('claude', { tokens: 914_230 })}
        accountLabel="System default"
        usagePercentageDisplay="used"
      />
      <ProviderIdentityCard
        p={CLAUDE_SUBSCRIPTION}
        accountLabel="Personal · Pro"
        usagePercentageDisplay="used"
      />
    </div>
  )
})
