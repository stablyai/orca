import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StatusBarItem } from '../../../shared/ui-chrome/ui-chrome-types'
import { resolveProviderUsagePolicy } from '../../providers/accounts/provider-usage-policy'
import { fetchAntigravityRateLimits } from '../providers/antigravity/antigravity-usage-fetcher'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { RateLimitService } from './rate-limit-service'

const { unavailable } = vi.hoisted(() => ({
  unavailable:
    (provider: ProviderRateLimits['provider']) => async (): Promise<ProviderRateLimits> => ({
      provider,
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: null,
      status: 'unavailable'
    })
}))

vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))
vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: vi.fn()
}))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: unavailable('opencode-go')
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({ fetchKimiRateLimits: vi.fn() }))
vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: unavailable('minimax')
}))
vi.mock('../providers/grok/grok-fetcher', () => ({ fetchGrokRateLimits: unavailable('grok') }))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../providers/cursor/cursor-fetcher', () => ({
  fetchCursorRateLimits: unavailable('cursor')
}))
vi.mock('../providers/cursor/cursor-auth', () => ({
  readCursorAuthSession: async () => ({ status: 'missing' })
}))
vi.mock('../providers/zcode/zcode-usage-fetcher', () => ({
  fetchZcodeRateLimits: unavailable('zcode')
}))
vi.mock('../providers/muse/muse-usage-fetcher', () => ({
  fetchMuseRateLimits: unavailable('muse')
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

const start = Date.parse('2026-12-01T00:00:00Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.mocked(fetchAntigravityRateLimits).mockReset()
  vi.mocked(fetchActiveClaudeRateLimits).mockReset().mockImplementation(unavailable('claude'))
  vi.mocked(fetchCodexRateLimits).mockReset().mockImplementation(unavailable('codex'))
  vi.mocked(fetchKimiRateLimits).mockReset().mockImplementation(unavailable('kimi'))
})

afterEach(() => {
  vi.useRealTimers()
})

function antigravityOk(usedPercent: number, authProvenance: string): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent,
      windowMinutes: 10_080,
      resetsAt: start + 86_400_000,
      resetDescription: null
    },
    buckets: [
      {
        name: 'Gemini models',
        group: 'Gemini models',
        usedPercent,
        windowMinutes: 10_080,
        resetsAt: start + 86_400_000,
        resetDescription: null
      }
    ],
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance }
  }
}

function claudeOk(usedPercent: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}

it('does not block Claude account OAuth refresh or manual refresh behind a slow Antigravity probe', async () => {
  const service = new RateLimitService()
  const slowAgy = Promise.withResolvers<ProviderRateLimits>()
  const agyStarted = Promise.withResolvers<void>()
  let claudePercent = 20
  vi.mocked(fetchActiveClaudeRateLimits).mockImplementation(async () => claudeOk(claudePercent))
  vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => {
    agyStarted.resolve()
    return slowAgy.promise
  })

  try {
    // Background cycle completes without waiting for slow agy --version / /usage.
    const background = service.refreshIfStale()
    await agyStarted.promise
    await expect(background).resolves.toMatchObject({
      claude: expect.objectContaining({ session: expect.objectContaining({ usedPercent: 20 }) })
    })

    // Account OAuth refresh runs immediately while the slow Antigravity probe is still pending.
    claudePercent = 55
    const switched = await service.refreshForClaudeAccountChange()
    expect(switched.claude?.session?.usedPercent).toBe(55)

    // Manual refresh also completes immediately while Antigravity is still pending.
    claudePercent = 70
    const manual = await service.refresh()
    expect(manual.claude?.session?.usedPercent).toBe(70)

    slowAgy.resolve(antigravityOk(42, 'host'))
    await vi.waitFor(async () => {
      expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(42)
    })
  } finally {
    slowAgy.resolve(antigravityOk(42, 'host'))
    service.stop()
  }
})

it('refreshes Antigravity when re-enabled during an in-flight Codex fetch', async () => {
  const service = new RateLimitService()
  let statusBarItems: StatusBarItem[] = ['codex']
  service.setProviderUsagePolicyResolver((provider, context) =>
    resolveProviderUsagePolicy(
      provider,
      { disabledTuiAgents: [], claudeManagedAccounts: [], codexManagedAccounts: [] },
      { statusBarVisible: true, statusBarItems },
      context
    )
  )
  const releaseViewer = service.addUsageViewer()
  const codex = Promise.withResolvers<ProviderRateLimits>()
  const codexStarted = Promise.withResolvers<void>()
  vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
    codexStarted.resolve()
    return codex.promise
  })
  vi.mocked(fetchAntigravityRateLimits).mockResolvedValue(antigravityOk(15, 'host'))
  const inFlight = service.refreshForCodexAccountChange()
  try {
    await codexStarted.promise
    statusBarItems = ['codex', 'antigravity']
    service.reconcileProviderUsage()
    await vi.advanceTimersByTimeAsync(0)
    expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(15)
  } finally {
    codex.resolve(await unavailable('codex')())
    await inFlight
    releaseViewer()
    service.stop()
  }
})

it('evicts stale Windows host quota rows on target change and never merges them across provenances', async () => {
  const service = new RateLimitService()
  service.setAntigravityFetchTarget({ runtime: 'host', wslDistro: null })

  try {
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(88, 'host'))
    const hostState = await service.refreshAntigravity()
    expect(hostState.antigravity?.buckets?.[0]?.usedPercent).toBe(88)
    expect(hostState.antigravity?.usageMetadata?.authProvenance).toBe('host')

    // Start a slow host read, then switch target to WSL before it finishes.
    const slowHost = Promise.withResolvers<ProviderRateLimits>()
    let hostSignalAborted = false
    vi.mocked(fetchAntigravityRateLimits).mockImplementationOnce(async (options) => {
      options?.signal?.addEventListener('abort', () => {
        hostSignalAborted = true
      })
      return slowHost.promise
    })
    const pendingHost = service.refreshAntigravity()
    await vi.waitFor(() => expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2))

    service.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    expect(hostSignalAborted).toBe(true)
    // Stale Windows host buckets are cleared immediately on target change.
    expect((await service.getState()).antigravity).toBeNull()

    // Even if the superseded host promise resolves late, it cannot overwrite the WSL target.
    slowHost.resolve(antigravityOk(99, 'host'))
    await pendingHost
    expect((await service.getState()).antigravity).toBeNull()

    // A WSL transient error must not inherit prior buckets from another provenance (e.g. default distro change).
    service.setAntigravityFetchTarget({ runtime: 'wsl', wslDistro: null })
    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce(antigravityOk(33, 'wsl:ubuntu'))
    expect((await service.refreshAntigravity()).antigravity?.buckets?.[0]?.usedPercent).toBe(33)

    vi.mocked(fetchAntigravityRateLimits).mockResolvedValueOnce({
      provider: 'antigravity',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'WSL read timed out',
      status: 'error',
      usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'wsl:debian' }
    })
    const afterDistroError = await service.refreshAntigravity()
    expect(afterDistroError.antigravity?.status).toBe('error')
    expect(afterDistroError.antigravity?.buckets).toBeUndefined()
    expect(afterDistroError.antigravity?.usageMetadata?.authProvenance).toBe('wsl:debian')
  } finally {
    service.stop()
  }
})
