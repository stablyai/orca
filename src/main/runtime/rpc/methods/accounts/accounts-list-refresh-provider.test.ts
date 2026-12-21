import { beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { resolveProviderUsagePolicy } from '../../../../providers/accounts/provider-usage-policy'
import { fetchCursorRateLimits } from '../../../../rate-limits/providers/cursor/cursor-fetcher'
import { fetchGrokRateLimits } from '../../../../rate-limits/providers/grok/grok-fetcher'
import { fetchOpenCodeGoUsage } from '../../../../rate-limits/providers/opencode-go/opencode-go-usage-source-selection'
import { fetchZcodeRateLimits } from '../../../../rate-limits/providers/zcode/zcode-usage-fetcher'
import { fetchCodexRateLimits } from '../../../../rate-limits/providers/codex/codex-fetcher'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import { RuntimeAccountController } from '../../../agent-session/environment/runtime-account-controller'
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
    const fetchInactiveCodexSpy = vi
      .spyOn(rateLimits, 'fetchInactiveCodexAccountsOnOpen')
      .mockResolvedValue()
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
    expect(fetchInactiveCodexSpy).toHaveBeenCalledWith()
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

it.each([10, 100])(
  'keeps the 60s inactive-account debounce across consecutive remote codex refreshes (N=%i)',
  async (size) => {
    const rateLimits = new RateLimitService()
    const now = FIXED_NOW_MS
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    rateLimits.setProviderUsagePolicyResolver(() => 'enabled')
    const inactiveAccounts = Array.from({ length: size }, (_, i) => ({
      id: `inactive-${i}`,
      resolveHome: async () => ({
        kind: 'ready' as const,
        managedHomePath: `/tmp/codex-${i}`,
        backendUsageOnly: true
      })
    }))
    const roster = vi.fn(() => inactiveAccounts)
    rateLimits.setInactiveCodexAccountsResolver(roster)
    vi.spyOn(rateLimits, 'refreshCodexForTarget').mockResolvedValue(await rateLimits.getState())
    vi.mocked(fetchCodexRateLimits).mockReset().mockResolvedValue(okReading('codex', 20))

    const context: RpcContext = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: accounts.list only touches getUsageRateLimits and getAccountsSnapshot on runtime.
      runtime: {
        getUsageRateLimits: () => rateLimits,
        refreshAccountsForMobile: vi.fn(),
        getAccountsSnapshot: async () => ({ rateLimits: await rateLimits.getState() })
      } as unknown as RpcContext['runtime'],
      caller: { kind: 'local-cli' }
    }
    if ('stream' in listMethod) {
      throw new Error('accounts.list streams')
    }

    try {
      await listMethod.handler(
        listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'codex' }),
        context
      )
      expect(fetchCodexRateLimits).toHaveBeenCalledTimes(size)
      roster.mockClear()
      vi.mocked(fetchCodexRateLimits).mockClear()

      // Consecutive remote refresh within 60s admits zero inactive fetches and only O(1) getState reads (not O(N)).
      clock.mockReturnValue(now + 10_000)
      await listMethod.handler(
        listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'codex' }),
        context
      )
      expect(roster).toHaveBeenCalledTimes(2)
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
    } finally {
      rateLimits.stop()
      clock.mockRestore()
    }
  }
)

it('never initiates inactive Claude sweeps from mobile broad or subscriber refresh, and runs explicit claude active-first bounded to 10s', async () => {
  vi.useFakeTimers()
  const rateLimits = new RateLimitService()
  const refreshSpy = vi.spyOn(rateLimits, 'refresh').mockResolvedValue(await rateLimits.getState())
  const staleSpy = vi
    .spyOn(rateLimits, 'refreshIfStale')
    .mockResolvedValue(await rateLimits.getState())
  const inactiveClaudeSpy = vi
    .spyOn(rateLimits, 'fetchInactiveClaudeAccountsOnOpen')
    .mockResolvedValue()
  const inactiveCodexSpy = vi
    .spyOn(rateLimits, 'fetchInactiveCodexAccountsOnOpen')
    .mockResolvedValue()
  const inactiveAgSpy = vi
    .spyOn(rateLimits, 'fetchInactiveAntigravityAccountsOnOpen')
    .mockResolvedValue()

  const controller = new RuntimeAccountController()
  controller.setServices({
    rateLimits,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refreshForMobile and refreshForMobileSubscriber only access rateLimits.
    claudeAccounts: {} as unknown as Parameters<typeof controller.setServices>[0]['claudeAccounts'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: refreshForMobile and refreshForMobileSubscriber only access rateLimits.
    codexAccounts: {} as unknown as Parameters<typeof controller.setServices>[0]['codexAccounts']
  })

  try {
    await controller.refreshForMobile(['claude'])
    await controller.refreshForMobile()
    await controller.refreshForMobileSubscriber()
    expect(refreshSpy).toHaveBeenCalledTimes(2)
    expect(staleSpy).toHaveBeenCalledTimes(1)
    expect(inactiveCodexSpy).toHaveBeenCalledTimes(3)
    expect(inactiveAgSpy).toHaveBeenCalledTimes(2)
    expect(inactiveClaudeSpy).not.toHaveBeenCalled()

    // Explicit provider='claude' awaits active refresh BEFORE starting inactive sweep, bounded to 10s.
    const activeStarted = Promise.withResolvers<void>()
    const inactiveStarted = Promise.withResolvers<void>()
    const activeGate = Promise.withResolvers<Awaited<ReturnType<typeof rateLimits.getState>>>()
    const inactiveGate = Promise.withResolvers<void>()
    const order: string[] = []
    vi.spyOn(rateLimits, 'refreshClaudeForTarget').mockImplementationOnce(() => {
      order.push('active:start')
      activeStarted.resolve()
      return activeGate.promise
    })
    inactiveClaudeSpy.mockImplementationOnce(() => {
      order.push('inactive:start')
      inactiveStarted.resolve()
      return inactiveGate.promise
    })

    const context: RpcContext = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: accounts.list only touches getUsageRateLimits and getAccountsSnapshot.
      runtime: {
        getUsageRateLimits: () => rateLimits,
        getAccountsSnapshot: async () => ({ rateLimits: await rateLimits.getState() })
      } as unknown as RpcContext['runtime'],
      caller: { kind: 'local-cli' }
    }
    if ('stream' in listMethod) {
      throw new Error('accounts.list streams')
    }

    const rpcPromise = listMethod.handler(
      listMethod.params!.parse({ refreshUsage: true, refreshProvider: 'claude' }),
      context
    )
    await activeStarted.promise
    expect(order).toEqual(['active:start'])

    activeGate.resolve(await rateLimits.getState())
    await inactiveStarted.promise
    expect(order).toEqual(['active:start', 'inactive:start'])

    // Even if a paced inactive sweep takes >10s, the RPC returns at the 10s bound.
    await vi.advanceTimersByTimeAsync(10_000)
    await rpcPromise
    inactiveGate.resolve()
  } finally {
    rateLimits.stop()
    vi.useRealTimers()
  }
})
