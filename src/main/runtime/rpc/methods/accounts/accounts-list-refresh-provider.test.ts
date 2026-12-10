import { beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveProviderUsagePolicy } from '../../../../providers/accounts/provider-usage-policy'
import { fetchCursorRateLimits } from '../../../../rate-limits/providers/cursor/cursor-fetcher'
import { fetchGrokRateLimits } from '../../../../rate-limits/providers/grok/grok-fetcher'
import { fetchOpenCodeGoUsage } from '../../../../rate-limits/providers/opencode-go/opencode-go-usage-source-selection'
import { fetchZcodeRateLimits } from '../../../../rate-limits/providers/zcode/zcode-usage-fetcher'
import { fetchCodexRateLimits } from '../../../../rate-limits/providers/codex/codex-fetcher'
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
vi.mock('../../../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))

const listMethod = eraseRpcMethods(ACCOUNT_METHODS).find(
  (method) => method.name === 'accounts.list'
)!

beforeEach(() => {
  vi.mocked(fetchGrokRateLimits).mockReset().mockResolvedValue(okReading('grok', 11))
  vi.mocked(fetchCursorRateLimits).mockReset().mockResolvedValue(okReading('cursor', 22))
  vi.mocked(fetchOpenCodeGoUsage).mockReset().mockResolvedValue(okReading('opencode-go', 33))
  vi.mocked(fetchZcodeRateLimits).mockReset().mockResolvedValue(okReading('zcode', 44))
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

    expect(refreshAccountsForMobile).toHaveBeenCalledTimes(1)
    expect(fetchGrokRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchCursorRateLimits).toHaveBeenCalledTimes(1)
    expect(fetchOpenCodeGoUsage).toHaveBeenCalledTimes(1)
    expect(fetchZcodeRateLimits).toHaveBeenCalledTimes(1)

    const refreshClaudeSpy = vi
      .spyOn(rateLimits, 'refreshClaudeForTarget')
      .mockResolvedValue(await rateLimits.getState())
    const fetchInactiveClaudeSpy = vi
      .spyOn(rateLimits, 'fetchInactiveClaudeAccountsOnOpen')
      .mockResolvedValue()
    const refreshCodexSpy = vi
      .spyOn(rateLimits, 'refreshCodexForTarget')
      .mockResolvedValue(await rateLimits.getState())
    const refreshAntigravitySpy = vi
      .spyOn(rateLimits, 'refreshAntigravity')
      .mockResolvedValue(await rateLimits.getState())

    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'claude' }),
      context
    )
    expect(refreshAccountsForMobile).toHaveBeenCalledTimes(1)
    expect(refreshClaudeSpy).toHaveBeenCalledTimes(1)
    expect(fetchInactiveClaudeSpy).toHaveBeenCalledWith(false, true)
    expect(refreshCodexSpy).not.toHaveBeenCalled()
    expect(refreshAntigravitySpy).not.toHaveBeenCalled()

    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'codex' }),
      context
    )
    expect(refreshAccountsForMobile).toHaveBeenCalledTimes(1)
    expect(refreshCodexSpy).toHaveBeenCalledTimes(1)
    expect(refreshClaudeSpy).toHaveBeenCalledTimes(1)
    expect(refreshAntigravitySpy).not.toHaveBeenCalled()

    await listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'antigravity' }),
      context
    )
    expect(refreshAccountsForMobile).toHaveBeenCalledTimes(1)
    expect(refreshAntigravitySpy).toHaveBeenCalledWith({ allowDisabled: false })
    expect(refreshClaudeSpy).toHaveBeenCalledTimes(1)
    expect(refreshCodexSpy).toHaveBeenCalledTimes(1)
  } finally {
    rateLimits.stop()
  }
})

it('refreshes inactive Codex usage on explicit RPC during privacy mode and preserves background gating', async () => {
  const rateLimits = new RateLimitService()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW_MS)
  rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
  rateLimits.setInactiveCodexAccountsResolver(() => [
    {
      id: 'inactive',
      resolveHome: async () => ({
        kind: 'ready',
        managedHomePath: '/tmp/codex-inactive',
        backendUsageOnly: true
      })
    }
  ])
  vi.mocked(fetchCodexRateLimits).mockReset().mockResolvedValue(okReading('codex', 20))
  const context: RpcContext = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this accounts.list request only reads the usage service and account snapshot.
    runtime: {
      getUsageRateLimits: () => rateLimits,
      getAccountsSnapshot: async () => ({ rateLimits: await rateLimits.getState() })
    } as unknown as RpcContext['runtime'],
    caller: { kind: 'local-cli' }
  }
  if ('stream' in listMethod) {
    throw new Error('accounts.list streams')
  }
  const readInactive = async () => (await rateLimits.getState()).inactiveCodexAccounts[0]

  try {
    await rateLimits.fetchInactiveCodexAccountsOnOpen()
    expect((await readInactive())?.rateLimits?.session?.usedPercent).toBe(20)

    clock.mockReturnValue(FIXED_NOW_MS + 10_000)
    vi.mocked(fetchCodexRateLimits).mockResolvedValue(okReading('codex', 65))
    await rateLimits.fetchInactiveCodexAccountsOnOpen()
    expect((await readInactive())?.rateLimits?.session?.usedPercent).toBe(20)

    rateLimits.setUsageNetworkPaused(true)
    await listMethod.handler(listMethod.params!.parse({ refreshProvider: 'codex' }), context)
    expect(await readInactive()).toMatchObject({
      accountId: 'inactive',
      rateLimits: { status: 'ok', session: { usedPercent: 65 } },
      isFetching: false
    })

    clock.mockReturnValue(FIXED_NOW_MS + 80_000)
    vi.mocked(fetchCodexRateLimits).mockResolvedValue(okReading('codex', 91))
    await rateLimits.fetchInactiveCodexAccountsOnOpen()
    expect((await readInactive())?.rateLimits?.session?.usedPercent).toBe(65)
  } finally {
    rateLimits.stop()
    clock.mockRestore()
  }
})
