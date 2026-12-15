import { afterEach, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../../../antigravity/agy-account-selection'
import { readSessionAccountUsage } from './structured-agent-session-account-usage'

vi.mock('../../../../../antigravity/native-account-host', () => ({
  getAntigravityAccountService: async () => ({
    listAccounts: async () => ({
      selectedAccountId: 'next',
      accounts: [{ id: 'next', email: 'next@example.test' }],
      currentAccount: { email: 'old@example.test' }
    })
  })
}))
vi.mock('../creation/structured-agent-session-gate', () => ({}))
vi.mock('../../../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => ({
    selectedProfile: () => ({ accountId: 'next' }),
    accountUsagePreparation: () => ({
      configDir: '/next',
      provenance: 'profile:next',
      envPatch: {},
      readingAccount: { accountId: 'next', runtime: 'host', wslDistro: null }
    })
  })
}))
vi.mock('../../../../../rate-limits/providers/claude/claude-non-subscription-auth', () => ({
  claudeUsesNonSubscriptionAuth: async () => false
}))
vi.mock('../../../../agent-session/environment/structured-agent-shell-environment', () => ({
  createStructuredAgentEnvironmentResolvers: () => ({ resolveAgentEnvironment: async () => ({}) })
}))

afterEach(() => {
  vi.restoreAllMocks()
})
function read(provider: string, cachedId = 'old') {
  const limits = {
    provider,
    status: 'ok',
    session: { utilization: 25 },
    weekly: null,
    usageMetadata: { account: { id: cachedId } }
  }
  const context = {
    record: { provider, accountHome: { path: '/old', variable: 'CODEX_HOME' } },
    host: {
      deps: {
        agents: {
          registration: () => ({
            adapter: {
              readAccountUsage: async () => ({
                live: true,
                account: { email: 'live@example.test' },
                rateLimits: limits
              })
            }
          })
        }
      }
    },
    runtime: {
      requireStore: () => ({
        getSettings: () => ({
          claudeOAuthUsageEnabled: false,
          claudeManagedAccounts: [{ id: 'next', email: 'next@example.test' }]
        })
      }),
      getUsageRateLimits: () => ({
        getState: async () => ({ antigravity: limits }),
        cachedAccountUsage: () => new Map()
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the account read dependencies are reached.
  const request = context as unknown as Parameters<typeof readSessionAccountUsage>[0]
  return readSessionAccountUsage(request)
}

it('preserves the live Codex account on a shared home', async () => {
  expect(await read('codex')).toMatchObject({
    status: 'ok',
    account: { kind: 'shared', email: 'live@example.test' }
  })
})
it('names the selected Claude account even without OAuth usage', async () => {
  expect(await read('claude')).toMatchObject({
    status: 'ok',
    account: { kind: 'managed', email: 'next@example.test' },
    rateLimits: { status: 'unavailable', provider: 'claude' }
  })
})
it('never shows another login’s quota beside the selected Antigravity account', async () => {
  vi.spyOn(AGY_HOST_SELECTION, 'target').mockReturnValue('next')
  expect(await read('antigravity')).toMatchObject({
    status: 'ok',
    account: { kind: 'managed', email: 'next@example.test' },
    rateLimits: { status: 'unavailable', session: null, weekly: null }
  })
  expect(await read('antigravity', 'next')).toMatchObject({
    rateLimits: { status: 'ok', session: { utilization: 25 } }
  })
})
