import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  usageSummaryWithoutResetWindows,
  withoutResetWindows
} from '../../../shared/agent-usage/rate-limits/without-reset-windows'
import { DEFAULT_STATUS_BAR_ITEMS } from '../../../shared/status-bar/status-bar-defaults'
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
vi.mock('../providers/mistral-vibe/mistral-vibe-usage-fetcher', () => ({
  fetchMistralVibeRateLimits: unavailable('mistral-vibe')
}))
vi.mock('../providers/copilot/copilot-fetcher', () => ({
  fetchCopilotRateLimits: async () => ({
    configured: false,
    rateLimits: await unavailable('copilot')()
  })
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

it('triggers Antigravity on its own lane when re-enabled or joined by a paired viewer mid-cycle', async () => {
  const service = new RateLimitService()
  const policyState: {
    statusBarVisible: boolean
    statusBarItems: StatusBarItem[]
  } = {
    statusBarVisible: true,
    statusBarItems: DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'antigravity')
  }
  service.setProviderUsagePolicyResolver((provider, context) =>
    resolveProviderUsagePolicy(
      provider,
      { disabledTuiAgents: [], claudeManagedAccounts: [], codexManagedAccounts: [] },
      policyState,
      context
    )
  )
  vi.mocked(fetchAntigravityRateLimits).mockImplementation(async () => antigravityOk(15, 'host'))

  try {
    // 1. Re-enabling Antigravity while a shared-lane refresh is in flight launches Antigravity immediately
    // without dropping behind fullFetchQueued or forcing a redundant second shared-lane cycle.
    const releaseViewer = service.addUsageViewer()
    try {
      const kimiGate = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchKimiRateLimits).mockImplementationOnce(() => kimiGate.promise)
      const inFlight = service.refresh()
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

      policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
      service.reconcileProviderUsage()
      await vi.waitFor(async () => {
        expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(15)
      })
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)

      kimiGate.resolve(await unavailable('kimi')())
      await inFlight
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchKimiRateLimits).toHaveBeenCalledTimes(1)

      // 2. Disabling then immediately re-enabling Antigravity while its aborted run is still unwinding
      // queues a fresh Antigravity fetch once the aborted run settles.
      vi.mocked(fetchAntigravityRateLimits).mockClear()
      const abortedStarted = Promise.withResolvers<AbortSignal | undefined>()
      const abortedHold = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchAntigravityRateLimits)
        .mockImplementationOnce((options) => {
          abortedStarted.resolve(options?.signal)
          return abortedHold.promise
        })
        .mockImplementationOnce(async () => antigravityOk(61, 'host'))
      vi.advanceTimersByTime(5 * 60 * 1000)
      const slowRefresh = service.refresh()
      const abortedSignal = await abortedStarted.promise
      policyState.statusBarItems = DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'antigravity')
      service.reconcileProviderUsage()
      expect(abortedSignal?.aborted).toBe(true)

      policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
      service.reconcileProviderUsage()
      abortedHold.resolve(antigravityOk(99, 'host'))
      await slowRefresh
      await vi.waitFor(async () => {
        expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(61)
      })
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
    } finally {
      releaseViewer()
    }

    // 3. Connecting a paired viewer while the local status bar is hidden and a shared cycle is in flight
    // launches Antigravity immediately instead of dropping it behind fullFetchQueued.
    vi.mocked(fetchAntigravityRateLimits).mockClear()
    policyState.statusBarVisible = false
    policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
    service.reconcileProviderUsage()
    vi.advanceTimersByTime(5 * 60 * 1000)

    const kimiGate2 = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchKimiRateLimits).mockImplementationOnce(() => kimiGate2.promise)
    const sharedCycle = service.refresh()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchAntigravityRateLimits).not.toHaveBeenCalled()

    const releaseSecondViewer = service.addUsageViewer()
    try {
      await vi.waitFor(async () => {
        expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(15)
      })
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
      kimiGate2.resolve(await unavailable('kimi')())
      await sharedCycle
    } finally {
      releaseSecondViewer()
    }

    // 4. Disable during a read, disconnect the last viewer, re-enable with zero viewers, then
    // reconnect before the aborted read unwinds: Antigravity still refreshes once the old read settles.
    vi.mocked(fetchAntigravityRateLimits).mockClear()
    policyState.statusBarVisible = true
    policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
    service.reconcileProviderUsage()
    vi.advanceTimersByTime(5 * 60 * 1000)

    const unwindingStarted = Promise.withResolvers<AbortSignal | undefined>()
    const unwindingHold = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce((options) => {
        unwindingStarted.resolve(options?.signal)
        return unwindingHold.promise
      })
      .mockImplementationOnce(async () => antigravityOk(74, 'host'))

    const releaseThirdViewer = service.addUsageViewer()
    const startedCycle = service.refresh()
    const unwindingSignal = await unwindingStarted.promise
    policyState.statusBarItems = DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'antigravity')
    service.reconcileProviderUsage()
    expect(unwindingSignal?.aborted).toBe(true)
    releaseThirdViewer()

    // Re-enable while zero viewers are attached, then reconnect before the aborted fetch resolves.
    policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
    service.reconcileProviderUsage()
    const releaseReconnectedViewer = service.addUsageViewer()
    try {
      await service.refreshIfStale()
      unwindingHold.resolve(antigravityOk(99, 'host'))
      await startedCycle
      await vi.waitFor(async () => {
        expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(74)
      })
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
    } finally {
      releaseReconnectedViewer()
    }

    // 5. Re-enable with zero viewers, let the cancelled Antigravity read finish, then reconnect
    // while a shared fetch is in flight: the cancelled read's start timestamp must not suppress refresh.
    vi.mocked(fetchAntigravityRateLimits).mockClear()
    vi.advanceTimersByTime(5 * 60 * 1000)
    const cancelledStarted = Promise.withResolvers<AbortSignal | undefined>()
    const cancelledHold = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchAntigravityRateLimits)
      .mockImplementationOnce((options) => {
        cancelledStarted.resolve(options?.signal)
        return cancelledHold.promise
      })
      .mockImplementationOnce(async () => antigravityOk(83, 'host'))

    const releaseFourthViewer = service.addUsageViewer()
    const fourthCycle = service.refresh()
    const cancelledSignal = await cancelledStarted.promise
    policyState.statusBarItems = DEFAULT_STATUS_BAR_ITEMS.filter((item) => item !== 'antigravity')
    service.reconcileProviderUsage()
    expect(cancelledSignal?.aborted).toBe(true)
    releaseFourthViewer()

    policyState.statusBarItems = [...DEFAULT_STATUS_BAR_ITEMS]
    service.reconcileProviderUsage()
    cancelledHold.resolve(antigravityOk(99, 'host'))
    await fourthCycle
    await vi.advanceTimersByTimeAsync(0)
    expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(74)

    const claudeGate = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchActiveClaudeRateLimits).mockImplementationOnce(() => claudeGate.promise)
    const sharedBusy = service.refreshForClaudeAccountChange()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(1)
    const releaseFifthViewer = service.addUsageViewer()
    try {
      await vi.waitFor(async () => {
        expect((await service.getState()).antigravity?.weekly?.usedPercent).toBe(83)
      })
      expect(fetchAntigravityRateLimits).toHaveBeenCalledTimes(2)
      claudeGate.resolve(await unavailable('claude')())
      await sharedBusy
    } finally {
      releaseFifthViewer()
    }
  } finally {
    service.stop()
  }
})

it('keeps the Claude/GPT pool secondary when a read fails after every Gemini window reset', async () => {
  const service = new RateLimitService()
  const reset = start + 60_000
  const bucket = (id: string, group: string, usedPercent: number, resetsAt: number) => ({
    id,
    group,
    name: id,
    usedPercent,
    windowMinutes: 300,
    resetsAt,
    resetDescription: null
  })
  const gemini = bucket('gemini-5h', 'Gemini Models', 100, reset)
  const other = bucket('3p-5h', 'Claude and GPT models', 20, reset + 120_000)
  const failed: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: 0,
    error: 'timed out',
    status: 'error'
  }

  try {
    vi.mocked(fetchAntigravityRateLimits)
      .mockResolvedValueOnce({
        ...failed,
        session: gemini,
        buckets: [gemini, other],
        updatedAt: start,
        error: null,
        status: 'ok'
      })
      .mockResolvedValue(failed)
    await service.refreshAntigravity()

    // The second failure reads back what the first one kept.
    for (const now of [reset, reset + 30_000]) {
      vi.setSystemTime(now)
      const { antigravity } = await service.refreshAntigravity()
      expect(antigravity).toMatchObject({ status: 'error', error: 'timed out', session: null })
      expect(withoutResetWindows(antigravity!, now).buckets).toEqual([other])
      expect(usageSummaryWithoutResetWindows(antigravity!, now).buckets).toEqual([])
    }

    vi.setSystemTime(reset + 120_000)
    expect((await service.refreshAntigravity()).antigravity?.buckets).toBeUndefined()
  } finally {
    service.stop()
  }
})
