import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  InactiveAccountUsage,
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountSummary
} from '../../../../../shared/agent-accounts/managed-account-types'
import type { StatusBarUsageFormat } from '../../../../../shared/status-bar/status-bar-usage-format'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { StatusBarSurface } from '../StatusBarSurface'
import { ProviderSegment } from './StatusBarProviderSegment'
import { UsageUnitLabel } from './usage-unit-label'
import { getClaudeAccountUsageReadings } from './claude-account-usage-format'

// Why fixed and reset-free: shots must not depend on the clock. Only "Reset" has a past reset.
const NOW = Date.UTC(2026, 0, 1)
const ACCOUNTS_TEMPLATE = '| {account}[ 5h {5h}][ 7d {7d}]'
const ACCOUNTS_FORMAT: StatusBarUsageFormat = { template: '', claudeAccounts: ACCOUNTS_TEMPLATE }

function win(usedPercent: number, windowMinutes: number, resetsAt: number | null = null) {
  const usage: RateLimitWindow = { usedPercent, windowMinutes, resetsAt, resetDescription: null }
  return usage
}

function limits(
  provider: ProviderRateLimits['provider'],
  session: RateLimitWindow | null,
  weekly: RateLimitWindow | null
): ProviderRateLimits {
  return { provider, session, weekly, updatedAt: NOW, error: null, status: 'ok' }
}

function read(accountId: string, rateLimits: ProviderRateLimits): InactiveAccountUsage {
  return { accountId, rateLimits, updatedAt: NOW, isFetching: false }
}

// Seeded fakes: the active account, named ones, an unnamed one (shown as a #code), a 7d-only one,
// one whose 5h already reset, and one never read. Emails are never rendered.
const NAMES: Record<string, string> = {
  'fixture-active': 'Main',
  'fixture-work': 'Work',
  'fixture-weekly': 'Weekly only',
  'fixture-reset': 'Reset',
  'fixture-unread': 'Unread'
}
const ACCOUNT_IDS = [
  'fixture-active',
  'fixture-work',
  'fixture-side',
  'fixture-weekly',
  'fixture-reset',
  'fixture-unread'
]

function summary(id: string): ClaudeManagedAccountSummary {
  return {
    id,
    email: `${id}@example.invalid`,
    ...(id in NAMES ? { displayName: NAMES[id] } : {}),
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

function managed(id: string): ClaudeManagedAccount {
  return {
    id,
    email: `${id}@example.invalid`,
    managedAuthPath: `/home/fixture/.orca/claude/${id}`,
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
}

const ACTIVE_CLAUDE = limits('claude', win(31, 300), win(64, 10_080))
const CODEX = limits('codex', win(18, 300), win(40, 10_080))
const GEMINI = limits('gemini', win(9, 300), win(22, 10_080))

const INACTIVE = [
  read('fixture-active', ACTIVE_CLAUDE),
  read('fixture-work', limits('claude', win(0, 300), win(72, 10_080))),
  read('fixture-side', limits('claude', win(97, 300), win(42, 10_080))),
  read('fixture-weekly', limits('claude', null, win(55, 10_080))),
  read('fixture-reset', limits('claude', win(99, 300, NOW), win(30, 10_080)))
]

const READINGS = getClaudeAccountUsageReadings(
  {
    accounts: ACCOUNT_IDS.map(summary),
    activeAccountId: 'fixture-active',
    activeAccountIdsByRuntime: { host: 'fixture-active', wsl: {} }
  },
  INACTIVE
)

const ROWS: { label: string; mode: StatusBarUsageMode; compact: boolean }[] = [
  { label: 'detailed', mode: 'verbose', compact: false },
  { label: 'detailed · narrow', mode: 'verbose', compact: true },
  { label: 'compact', mode: 'compact', compact: true }
]

function footerFixture(format: StatusBarUsageFormat) {
  return defineFixture({
    width: 1100,
    store: { statusBarUsageFormat: format },
    render: () => (
      <div className="flex flex-col gap-2 bg-background p-3 text-xs">
        {ROWS.map((row) => (
          <div
            key={row.label}
            className="flex items-center gap-3 whitespace-nowrap rounded border border-border px-2 py-1"
          >
            <span className="w-32 shrink-0 text-muted-foreground">{row.label}</span>
            {row.mode === 'compact' ? <UsageUnitLabel display="used" /> : null}
            {[ACTIVE_CLAUDE, CODEX].map((p) => (
              <ProviderSegment
                key={p.provider}
                p={p}
                compact={row.compact}
                display="used"
                mode={row.mode}
                barMode={row.mode}
                accountReadings={READINGS}
              />
            ))}
          </div>
        ))}
      </div>
    )
  })
}

/** Template empty: must match today's footer exactly. */
export const footerDefault = footerFixture({ template: '' })
export const footerAccounts = footerFixture(ACCOUNTS_FORMAT)
export const footerTemplateAndAccounts = footerFixture({
  template: '{provider}[ 5h {5h}][ 7d {7d}]',
  claudeAccounts: ACCOUNTS_TEMPLATE
})

// Why: the chip with every account, clipped; the real bar drops account texts first (see surface*).
export const footerAccountsNarrow = defineFixture({
  width: 360,
  store: { statusBarUsageFormat: ACCOUNTS_FORMAT },
  render: () => (
    <div className="bg-background p-2">
      <div
        data-orca-status-bar=""
        className="flex h-6 items-center gap-3.5 overflow-clip whitespace-nowrap bg-background px-3.5 text-xs"
      >
        <UsageUnitLabel display="used" />
        {[ACTIVE_CLAUDE, CODEX].map((p) => (
          <ProviderSegment
            key={p.provider}
            p={p}
            compact
            display="used"
            mode="compact"
            accountReadings={READINGS}
          />
        ))}
      </div>
    </div>
  )
})

// Why the whole surface: the real controller, hook, measuring copies and overflow chip decide the layout.
function surfaceFixture(width: number) {
  return defineFixture({
    width,
    store: {
      settings: {
        ...getDefaultSettings('/home/fixture'),
        claudeManagedAccounts: ACCOUNT_IDS.map(managed),
        activeClaudeManagedAccountId: 'fixture-active',
        activeClaudeManagedAccountIdsByRuntime: { host: 'fixture-active', wsl: {} },
        managedAccountDisplayNames: { claude: NAMES }
      },
      rateLimits: createEmptyRateLimitState({
        claude: ACTIVE_CLAUDE,
        codex: CODEX,
        gemini: GEMINI,
        inactiveClaudeAccounts: INACTIVE
      }),
      statusBarUsageFormat: ACCOUNTS_FORMAT,
      statusBarVisible: true,
      statusBarItems: ['claude', 'codex', 'gemini'],
      detectedAgentIds: ['claude', 'codex', 'gemini'],
      ensureDetectedAgents: async () => ['claude', 'codex', 'gemini'],
      fetchInactiveClaudeAccountUsage: async () => {}
    },
    render: () => (
      <div className="bg-background pt-2">
        <StatusBarSurface floatingTerminalOpen={false} />
      </div>
    )
  })
}

export const surfaceNarrow = surfaceFixture(360)
export const surfaceMedium = surfaceFixture(600)
