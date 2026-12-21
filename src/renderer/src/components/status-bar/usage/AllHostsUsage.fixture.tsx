import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ClaudeManagedAccountSummary,
  CodexManagedAccountSummary
} from '../../../../../shared/agent-accounts/managed-account-types'
import type {
  ProviderRateLimits,
  RateLimitState,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'
import { StatusBarSurface } from '../StatusBarSurface'

const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function win(usedPercent: number, windowMinutes: number, resetsInMs: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + resetsInMs + 5_000, resetDescription: null }
}

function reading(
  provider: 'claude' | 'codex',
  planType: string,
  session: number,
  weekly: number,
  accountId?: string | null
): ProviderRateLimits {
  return {
    provider,
    planType,
    session: win(session, 300, 2 * HOUR + 10 * MIN),
    weekly: win(weekly, 10_080, 3 * DAY + 4 * HOUR),
    updatedAt: NOW - MIN,
    error: null,
    status: 'ok',
    ...(accountId === undefined
      ? {}
      : { usageMetadata: { readingAccount: { accountId, runtime: 'host', wslDistro: null } } })
  }
}

function claudeAccount(
  id: string,
  email: string,
  displayName?: string
): ClaudeManagedAccountSummary {
  return {
    id,
    email,
    displayName,
    authMethod: 'subscription-oauth',
    createdAt: NOW,
    updatedAt: NOW,
    lastAuthenticatedAt: NOW
  }
}

function codexAccount(id: string, email: string, displayName?: string): CodexManagedAccountSummary {
  return { id, email, displayName, createdAt: NOW, updatedAt: NOW, lastAuthenticatedAt: NOW }
}

const localClaude = {
  accounts: [
    claudeAccount('personal', 'sam@example.com', 'Personal'),
    claudeAccount('work', 'sam@acme.example', 'Work')
  ],
  activeAccountId: 'personal'
}
const localCodex = { accounts: [], activeAccountId: null }

const localUsage = createEmptyRateLimitState({
  claude: reading('claude', 'max', 34, 58, 'personal'),
  codex: {
    ...reading('codex', 'pro', 18, 41),
    rateLimitResetCredits: { availableCount: 2, nextExpiresAt: NOW + 9 * DAY }
  },
  inactiveClaudeAccounts: [
    {
      accountId: 'work',
      rateLimits: reading('claude', 'team', 6, 12, 'work'),
      updatedAt: NOW - 4 * MIN,
      isFetching: false
    }
  ]
})

function unavailable(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return { provider, session: null, weekly: null, status: 'unavailable', updatedAt: 0, error: null }
}

const emptyUsage = createEmptyRateLimitState({
  claude: unavailable('claude'),
  codex: unavailable('codex'),
  gemini: unavailable('gemini'),
  opencodeGo: unavailable('opencode-go'),
  kimi: unavailable('kimi'),
  minimax: unavailable('minimax'),
  grok: unavailable('grok'),
  cursor: unavailable('cursor'),
  copilot: unavailable('copilot'),
  zcode: unavailable('zcode'),
  muse: unavailable('muse'),
  deepseek: unavailable('deepseek'),
  mistralVibe: unavailable('mistral-vibe')
})

function host(id: string, name: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: id,
    preferredEndpointId: id,
    endpoints: []
  }
}

function snapshot(
  rateLimits: RateLimitState,
  codex: ProviderAccountsSnapshot['codex'] = { accounts: [], activeAccountId: null }
): ProviderAccountsSnapshot {
  return { claude: { accounts: [], activeAccountId: null }, codex, rateLimits }
}

// Why three hosts: one answers, one stopped answering, one has no agents signed in, so it stays hidden.
const SNAPSHOTS: Record<string, { snapshot: ProviderAccountsSnapshot; offline?: true }> = {
  'build-server': {
    snapshot: snapshot(
      createEmptyRateLimitState({
        codex: reading('codex', 'plus', 72, 64, 'ci'),
        inactiveCodexAccounts: [
          {
            accountId: 'codex-system-default',
            rateLimits: reading('codex', 'plus', 0, 9, null),
            updatedAt: NOW - 20 * MIN,
            isFetching: false
          }
        ]
      }),
      {
        accounts: [codexAccount('ci', 'ci@acme.example', 'CI')],
        activeAccountId: 'ci',
        systemDefault: {
          hasAuth: true,
          authKind: 'oauth',
          email: 'ops@acme.example',
          providerAccountId: null,
          workspaceLabel: null
        }
      }
    )
  },
  'studio-mac': {
    snapshot: snapshot(createEmptyRateLimitState({ claude: reading('claude', 'pro', 88, 47) })),
    offline: true
  },
  'spare-laptop': { snapshot: snapshot(createEmptyRateLimitState()) }
}

function usageFixture(
  view: 'all' | 'focused',
  mode: StatusBarUsageMode = 'verbose',
  empty = false,
  dismissed = false
) {
  return defineFixture({
    width: 560,
    store: {
      settings: { ...getDefaultSettings('/home/sam'), machineName: 'Sam MacBook' },
      runtimeEnvironments: [
        host('build-server', 'Build server'),
        host('studio-mac', 'Studio Mac'),
        host('spare-laptop', 'Spare laptop')
      ],
      runtimeEnvironmentCatalogHydrated: true,
      rateLimits: empty ? emptyUsage : localUsage,
      usageEmptyStateDismissed: dismissed,
      statusBarUsageMode: mode,
      statusBarVisible: true,
      statusBarItems: ['claude', 'codex'],
      detectedAgentIds: ['claude', 'codex'],
      ensureDetectedAgents: async () => ['claude', 'codex'],
      fetchInactiveClaudeAccountUsage: async () => {},
      fetchInactiveCodexAccountUsage: async () => {}
    },
    setup: () => {
      window.api.claudeAccounts.list = async () =>
        empty ? { accounts: [], activeAccountId: null } : localClaude
      window.api.codexAccounts.list = async () => localCodex
      window.api.runtimeEnvironments.subscribe = async ({ selector }, handlers) => {
        const host = SNAPSHOTS[selector]
        queueMicrotask(() => {
          if (!host) {
            return
          }
          handlers.onResponse?.({
            id: 'fixture',
            ok: true,
            _meta: { runtimeId: selector },
            result: { type: 'ready', snapshot: host.snapshot }
          })
          if (host.offline) {
            handlers.onClose?.()
          }
        })
        return { sendBinary: () => true, unsubscribe: () => {} }
      }
    },
    interact: async (frame) => {
      frame
        .querySelector<HTMLButtonElement>('button[data-usage-trigger]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      if (view === 'focused') {
        return
      }
      for (let attempt = 0; attempt < 50; attempt++) {
        const allHostsOption = Array.from(
          frame.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
        ).find((option) => option.textContent === 'All hosts')
        if (allHostsOption) {
          allHostsOption.click()
          for (let wait = 0; wait < 50; wait++) {
            if (frame.ownerDocument.querySelector('[data-usage-all-hosts]')) {
              return
            }
            await new Promise((resolve) => setTimeout(resolve, 20))
          }
          throw new Error('All hosts view did not appear')
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error('All hosts option did not appear')
    },
    render: () => (
      <div className="flex h-[760px] flex-col justify-end bg-background">
        <StatusBarSurface floatingTerminalOpen={false} />
      </div>
    )
  })
}

export const allHosts = usageFixture('all')
export const allHostsCompact = usageFixture('all', 'compact')
export const focusedHost = usageFixture('focused')

export const focusedHostCompact = usageFixture('focused', 'compact')
export const emptyAll = usageFixture('all', 'verbose', true)
export const emptyDismissed = usageFixture('all', 'verbose', true, true)
export const emptyFocused = usageFixture('focused', 'verbose', true)
