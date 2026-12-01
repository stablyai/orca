import { beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveProviderUsagePolicy } from '../../../../providers/accounts/provider-usage-policy'
import { fetchAntigravityRateLimits } from '../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher'
import { fetchCursorRateLimits } from '../../../../rate-limits/providers/cursor/cursor-fetcher'
import { fetchGrokRateLimits } from '../../../../rate-limits/providers/grok/grok-fetcher'
import { fetchOpenCodeGoUsage } from '../../../../rate-limits/providers/opencode-go/opencode-go-usage-source-selection'
import { fetchZcodeRateLimits } from '../../../../rate-limits/providers/zcode/zcode-usage-fetcher'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { ACCOUNT_METHODS } from './accounts'

const FIXED_NOW_MS = 1_700_000_000_000

const okReading = (
  provider: ProviderRateLimits['provider'],
  usedPercent: number
): ProviderRateLimits => ({
  provider,
  session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
  weekly: null,
  updatedAt: FIXED_NOW_MS,
  error: null,
  status: 'ok'
})

vi.mock('../../../../rate-limits/providers/grok/grok-fetcher', () => ({
  fetchGrokRateLimits: vi.fn()
}))
vi.mock('../../../../rate-limits/providers/grok/grok-auth', () => ({
  readGrokAuthSession: vi.fn(() => ({ status: 'missing' as const }))
}))
vi.mock('../../../../rate-limits/providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: vi.fn()
}))
vi.mock('../../../../rate-limits/providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: vi.fn(async () => ({ status: 'missing' as const }))
}))
vi.mock('../../../../rate-limits/providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: vi.fn()
}))
vi.mock('../../../../rate-limits/providers/kimi/kimi-fetcher', () => ({
  fetchKimiRateLimits: vi.fn(async () => ({
    provider: 'kimi' as const,
    session: null,
    weekly: null,
    updatedAt: 0,
    error: null,
    status: 'unavailable' as const
  }))
}))
vi.mock('../../../../rate-limits/providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: vi.fn()
}))
vi.mock('../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))

const listMethod = eraseRpcMethods(ACCOUNT_METHODS).find(
  (method) => method.name === 'accounts.list'
)!

beforeEach(() => {
  vi.mocked(fetchGrokRateLimits).mockReset().mockResolvedValue(okReading('grok', 11))
  vi.mocked(fetchCursorRateLimits).mockReset().mockResolvedValue(okReading('cursor', 22))
  vi.mocked(fetchOpenCodeGoUsage).mockReset().mockResolvedValue(okReading('opencode-go', 33))
  vi.mocked(fetchZcodeRateLimits).mockReset().mockResolvedValue(okReading('zcode', 44))
  vi.mocked(fetchAntigravityRateLimits).mockReset().mockResolvedValue(okReading('antigravity', 55))
})

it('routes accounts.list refreshProvider to single-provider explicit refreshes while global refresh skips disabled+hidden providers', async () => {
  const rateLimits = new RateLimitService()
  rateLimits.setOpenCodeGoConfigResolver(
    () => ({ sessionCookie: '', workspaceIdOverride: '' }),
    async () => ''
  )
  rateLimits.setZcodePlanConfigResolver(async () => ({ site: 'zai', apiKey: '' }))
  rateLimits.setProviderUsagePolicyResolver((provider, context) =>
    resolveProviderUsagePolicy(
      provider,
      {
        disabledTuiAgents: [
          'claude',
          'claude-agent-teams',
          'codex',
          'grok',
          'cursor',
          'opencode',
          'opencode2',
          'zcode',
          'muse'
        ],
        claudeManagedAccounts: [],
        codexManagedAccounts: []
      },
      { statusBarVisible: false, statusBarItems: [] },
      context
    )
  )

  const refreshAccountsForMobile = vi.fn(async () => {
    await rateLimits.refresh()
  })
  const context: RpcContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: accounts.list only touches getUsageRateLimits, refreshAccountsForMobile, and getAccountsSnapshot on runtime.
    runtime: {
      getUsageRateLimits: () => rateLimits,
      refreshAccountsForMobile,
      getAccountsSnapshot: async () => ({ rateLimits: await rateLimits.getState() })
    } as unknown as RpcContext['runtime'],
    caller: { kind: 'local-cli' }
  }

  if ('stream' in listMethod) {
    throw new Error('accounts.list streams')
  }

  try {
    await listMethod.handler(listMethod.params!.parse({ refreshUsage: true }), context)
    expect(refreshAccountsForMobile).toHaveBeenCalledTimes(1)
    expect(fetchGrokRateLimits).not.toHaveBeenCalled()
    expect(fetchCursorRateLimits).not.toHaveBeenCalled()
    expect(fetchOpenCodeGoUsage).not.toHaveBeenCalled()
    expect(fetchZcodeRateLimits).not.toHaveBeenCalled()
    expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

    rateLimits.setAntigravityUsageEnabledResolver(() => true)

    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'grok' }),
      context
    )
    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'cursor' }),
      context
    )
    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'opencode-go' }),
      context
    )
    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'zcode' }),
      context
    )
    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'antigravity' }),
      context
    )

    expect(refreshAccountsForMobile).toHaveBeenCalledTimes(1)
    expect(fetchGrokRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchCursorRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchOpenCodeGoUsage).toHaveBeenCalledTimes(1)
    expect(fetchZcodeRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
  } finally {
    rateLimits.stop()
  }
})
