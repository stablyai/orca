import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchGrokRateLimits } from '../providers/grok/grok-fetcher'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { readCredentialPathsFingerprint } from './credential-change-fingerprint'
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
vi.mock('../providers/grok/grok-fetcher', () => ({ fetchGrokRateLimits: vi.fn() }))
vi.mock('../providers/grok/grok-auth', () => ({
  readGrokAuthSession: () => ({ status: 'missing' })
}))
vi.mock('../providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: unavailable('antigravity')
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
vi.mock('../providers/fireworks-nexus/fireworks-nexus-fetcher', () => ({
  fetchFireworksNexusUsage: unavailable('fireworks-nexus')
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

const start = Date.parse('2026-11-22T12:00:00Z')

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.mocked(fetchActiveClaudeRateLimits).mockReset().mockImplementation(unavailable('claude'))
  vi.mocked(fetchCodexRateLimits).mockReset().mockImplementation(unavailable('codex'))
  vi.mocked(fetchGrokRateLimits).mockReset().mockImplementation(unavailable('grok'))
  vi.mocked(fetchKimiRateLimits).mockReset().mockImplementation(unavailable('kimi'))
})

afterEach(() => {
  vi.useRealTimers()
})

function reading(
  provider: ProviderRateLimits['provider'],
  usedPercent: number
): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }
}

it('publishes local usage without a window activation and limits repeated owner returns', async () => {
  let usedPercent = 10
  vi.mocked(fetchKimiRateLimits).mockImplementation(async () => reading('kimi', usedPercent))
  const service = new RateLimitService()
  let published: RateLimitState | undefined
  let focused = true
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => focused,
    webContents: {
      send: (_channel: string, state: RateLimitState) => {
        published = state
      }
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach uses only the window methods above.
  service.attach(window as unknown as BrowserWindow)

  try {
    expect((await service.refresh()).kimi?.session?.usedPercent).toBe(10)

    usedPercent = 60
    vi.setSystemTime(start + 360_000)
    await expect(service.refreshOnOwnerReturn()).resolves.toBeUndefined()
    expect((await service.getState()).kimi?.session?.usedPercent).toBe(60)
    await vi.waitFor(() => expect(published?.kimi?.session?.usedPercent).toBe(60))

    usedPercent = 80
    // An unwatched return stamps the interval while leaving the stale reading eligible for refresh.
    focused = false
    vi.setSystemTime(start + 720_000)
    await service.refreshOnOwnerReturn()
    focused = true
    vi.setSystemTime(start + 780_000)
    await service.refreshOnOwnerReturn()
    expect((await service.getState()).kimi?.session?.usedPercent).toBe(60)

    vi.setSystemTime(start + 1_020_000)
    await service.refreshOnOwnerReturn()
    expect((await service.getState()).kimi?.session?.usedPercent).toBe(80)

    usedPercent = 90
    focused = false
    vi.setSystemTime(start + 1_680_000)
    await service.refreshOnOwnerReturn()
    focused = true
    vi.setSystemTime(start + 1_380_000)
    await service.refreshOnOwnerReturn()
    expect((await service.getState()).kimi?.session?.usedPercent).toBe(90)

    usedPercent = 95
    vi.setSystemTime(start + 1_680_000)
    await service.refreshOnOwnerReturn()
    expect((await service.getState()).kimi?.session?.usedPercent).toBe(95)
  } finally {
    service.stop()
  }
})

it('preserves a Codex reading when its home becomes gated during a full read', async () => {
  const service = new RateLimitService()
  const codex = vi.mocked(fetchCodexRateLimits)
  const kimi = vi.mocked(fetchKimiRateLimits)
  let gated = false
  service.setCodexHomePathResolver(() =>
    gated ? { kind: 'skip' } : { kind: 'ready', codexHomePath: null }
  )

  try {
    codex.mockImplementation(async () => reading('codex', 36))
    kimi.mockImplementation(async () => reading('kimi', 10))
    expect((await service.refresh()).codex?.session?.usedPercent).toBe(36)

    vi.setSystemTime(start + 290_000)
    codex.mockImplementationOnce(async () => {
      gated = true
      return reading('codex', 67)
    })
    expect((await service.refresh()).codex?.session?.usedPercent).toBe(36)

    vi.setSystemTime(start + 305_000)
    kimi.mockImplementation(async () => reading('kimi', 60))
    expect((await service.refreshIfStale()).kimi?.session?.usedPercent).toBe(10)

    vi.setSystemTime(start + 590_000)
    gated = false
    codex.mockImplementation(async () => reading('codex', 72))
    expect((await service.refreshIfStale()).codex?.session?.usedPercent).toBe(72)
  } finally {
    service.stop()
  }
})

function claudeFailure(error: string, retryAtMs?: number): ProviderRateLimits {
  return {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error,
    status: 'error',
    ...(retryAtMs === undefined
      ? {}
      : { usageMetadata: { failureKind: 'rate-limited', retryAtMs } })
  }
}

it('starts Claude backoff when a hold expires during full refresh preparation', async () => {
  const service = new RateLimitService()
  const claude = vi.mocked(fetchActiveClaudeRateLimits)
  const ready = { kind: 'ready' as const, codexHomePath: null }
  const homePrepared = Promise.withResolvers<typeof ready>()
  const preparingHome = Promise.withResolvers<void>()
  const resolveCodexHome = vi.fn(async () => ready)
  service.setCodexHomePathResolver(resolveCodexHome)

  try {
    claude.mockImplementation(async () => claudeFailure('Initial failure'))
    expect((await service.refresh()).claude?.error).toBe('Initial failure')

    const holdUntil = start + 310_000
    vi.setSystemTime(start + 1_000)
    claude.mockImplementation(async () => claudeFailure('Rate limited', holdUntil))
    expect((await service.refreshIfStale()).claude?.usageMetadata?.retryAtMs).toBe(holdUntil)

    vi.setSystemTime(start + 300_000)
    resolveCodexHome.mockImplementationOnce(() => {
      preparingHome.resolve()
      return homePrepared.promise
    })
    const activation = service.refreshIfStale()
    await preparingHome.promise
    vi.setSystemTime(holdUntil)
    claude.mockImplementation(async () => claudeFailure('Full read failed'))
    homePrepared.resolve(ready)
    expect((await activation).claude?.error).toBe('Full read failed')

    claude.mockImplementation(async () => reading('claude', 72))
    vi.setSystemTime(start + 311_000)
    expect((await service.refreshIfStale()).claude?.error).toBe('Full read failed')

    vi.setSystemTime(start + 429_000)
    expect((await service.refreshIfStale()).claude?.error).toBe('Full read failed')

    vi.setSystemTime(start + 430_000)
    expect((await service.refreshIfStale()).claude?.session?.usedPercent).toBe(72)
  } finally {
    homePrepared.resolve(ready)
    service.stop()
  }
})

it('skips disabled Kimi usage, aborts an in-flight read on disable, and resumes only Kimi when re-enabled', async () => {
  const service = new RateLimitService()
  let kimiEnabled = false
  const kimiHome = vi.fn(async () => ({
    runtime: 'host' as const,
    wslDistro: null,
    path: '/kimi'
  }))
  service.setKimiHomeResolver(kimiHome)
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'kimi' && !kimiEnabled ? 'disabled' : 'enabled'
  )
  vi.mocked(fetchCodexRateLimits).mockImplementation(async () => reading('codex', 36))

  try {
    const initial = await service.refresh()
    expect(initial.kimi?.status).toBe('unavailable')
    expect(initial.codex?.session?.usedPercent).toBe(36)
    expect(kimiHome).not.toHaveBeenCalled()
    expect(fetchKimiRateLimits).not.toHaveBeenCalled()

    // Re-enabling Kimi with no viewer schedules no network request until refreshed or watched.
    kimiEnabled = true
    service.reconcileProviderUsage()
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchKimiRateLimits).not.toHaveBeenCalled()

    // Disabling Kimi mid-flight aborts its request signal and discards any late result without stopping Codex.
    const started = Promise.withResolvers<AbortSignal | undefined>()
    const pendingKimi = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchKimiRateLimits).mockImplementationOnce((options) => {
      started.resolve(options?.signal)
      return pendingKimi.promise
    })
    const inFlight = service.refresh()
    const signal = await started.promise
    kimiEnabled = false
    service.reconcileProviderUsage()
    expect(signal?.aborted).toBe(true)
    pendingKimi.resolve(reading('kimi', 21))
    const afterAbort = await inFlight
    expect(afterAbort.kimi?.status).toBe('unavailable')
    expect(afterAbort.codex?.session?.usedPercent).toBe(36)

    // Re-enabling Kimi while a viewer is active refreshes only Kimi, with zero sibling admissions.
    const releaseViewer = service.addUsageViewer()
    try {
      vi.mocked(fetchCodexRateLimits).mockClear()
      vi.mocked(fetchActiveClaudeRateLimits).mockClear()
      vi.mocked(fetchKimiRateLimits).mockClear()
      vi.mocked(fetchKimiRateLimits).mockImplementationOnce(async () => reading('kimi', 52))
      kimiEnabled = true
      service.reconcileProviderUsage()
      await vi.waitFor(async () => {
        expect((await service.getState()).kimi?.session?.usedPercent).toBe(52)
      })
      expect(fetchKimiRateLimits).toHaveBeenCalledTimes(1)
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()

      // Disabling and re-enabling stale Kimi during an active cycle queues only a Kimi-only refresh.
      vi.setSystemTime(start + 305_000)
      const codexStarted = Promise.withResolvers<void>()
      const kimiStarted2 = Promise.withResolvers<void>()
      const pendingCodex = Promise.withResolvers<ProviderRateLimits>()
      const pendingKimi2 = Promise.withResolvers<ProviderRateLimits>()
      vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
        codexStarted.resolve()
        return pendingCodex.promise
      })
      vi.mocked(fetchKimiRateLimits)
        .mockImplementationOnce(() => {
          kimiStarted2.resolve()
          return pendingKimi2.promise
        })
        .mockImplementationOnce(async () => reading('kimi', 64))
      vi.mocked(fetchActiveClaudeRateLimits).mockClear()

      const activeCycle = service.refresh()
      await Promise.all([codexStarted.promise, kimiStarted2.promise])
      kimiEnabled = false
      service.reconcileProviderUsage()
      kimiEnabled = true
      service.reconcileProviderUsage()
      pendingKimi2.resolve(reading('kimi', 11))
      pendingCodex.resolve(reading('codex', 40))
      await activeCycle
      await vi.waitFor(async () => {
        expect((await service.getState()).kimi?.session?.usedPercent).toBe(64)
      })
      expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
      expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)
    } finally {
      releaseViewer()
    }
  } finally {
    service.stop()
  }
})

it('refreshes only Kimi when a viewer arrives after Kimi was re-enabled with fresh siblings', async () => {
  const service = new RateLimitService()
  let kimiEnabled = false
  service.setProviderUsagePolicyResolver((provider) =>
    provider === 'kimi' && !kimiEnabled ? 'disabled' : 'enabled'
  )
  vi.mocked(fetchCodexRateLimits).mockImplementation(async () => reading('codex', 36))

  try {
    expect((await service.refresh()).kimi?.status).toBe('unavailable')
    kimiEnabled = true
    service.reconcileProviderUsage()
    expect((await service.getState()).kimi).toBeNull()

    vi.mocked(fetchCodexRateLimits).mockClear()
    vi.mocked(fetchActiveClaudeRateLimits).mockClear()
    vi.mocked(fetchKimiRateLimits).mockClear()
    vi.mocked(fetchKimiRateLimits).mockImplementationOnce(async () => reading('kimi', 44))
    const releaseViewer = service.addUsageViewer()
    try {
      const state = await service.refreshIfStale()
      expect(state.kimi?.session?.usedPercent).toBe(44)
      expect(state.codex?.session?.usedPercent).toBe(36)
      expect(fetchKimiRateLimits).toHaveBeenCalledTimes(1)
      expect(fetchCodexRateLimits).not.toHaveBeenCalled()
      expect(fetchActiveClaudeRateLimits).not.toHaveBeenCalled()
    } finally {
      releaseViewer()
    }
  } finally {
    service.stop()
  }
})

it('refreshes only Kimi when a paired viewer connects mid-cycle and restores a stale suspended Kimi reading', async () => {
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((provider, context) =>
    provider === 'kimi' ? (context?.hasPairedViewer ? 'enabled' : 'disabled') : 'enabled'
  )
  vi.mocked(fetchCodexRateLimits).mockImplementation(async () => reading('codex', 36))
  vi.mocked(fetchKimiRateLimits).mockImplementationOnce(async () => reading('kimi', 19))

  try {
    const firstViewer = service.addUsageViewer()
    expect((await service.refresh()).kimi?.session?.usedPercent).toBe(19)
    firstViewer()
    expect((await service.getState()).kimi?.status).toBe('unavailable')

    // Advance past refetch debounce and start a shared cycle while Kimi is disabled (no viewer).
    vi.setSystemTime(start + 305_000)
    const codexStarted = Promise.withResolvers<void>()
    const pendingCodex = Promise.withResolvers<ProviderRateLimits>()
    vi.mocked(fetchCodexRateLimits).mockClear()
    vi.mocked(fetchActiveClaudeRateLimits).mockClear()
    vi.mocked(fetchKimiRateLimits).mockClear()
    vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
      codexStarted.resolve()
      return pendingCodex.promise
    })
    vi.mocked(fetchKimiRateLimits).mockImplementationOnce(async () => reading('kimi', 73))

    const inFlight = service.refresh()
    await codexStarted.promise

    // A paired viewer connects mid-cycle, restoring the stale suspended Kimi reading.
    const secondViewer = service.addUsageViewer()
    try {
      await service.refreshIfStale()
      pendingCodex.resolve(reading('codex', 42))
      await inFlight
      await vi.waitFor(async () => {
        expect((await service.getState()).kimi?.session?.usedPercent).toBe(73)
      })
      expect(fetchKimiRateLimits).toHaveBeenCalledTimes(1)
      expect(fetchCodexRateLimits).toHaveBeenCalledTimes(1)
      expect(fetchActiveClaudeRateLimits).toHaveBeenCalledTimes(1)
    } finally {
      secondViewer()
    }
  } finally {
    service.stop()
  }
})

it('waits five minutes to resend a login after a refresh throws', async () => {
  const service = new RateLimitService()
  const claude = vi.mocked(fetchActiveClaudeRateLimits)
  claude.mockImplementation(async () => claudeFailure('Sign in again'))
  let lookups = 0
  // Fails only on the lookup that follows the provider requests.
  service.setCodexHomePathResolver(() => {
    lookups += 1
    if (lookups % 2 === 0) {
      throw new Error('EACCES')
    }
    return { kind: 'ready', codexHomePath: null }
  })

  try {
    await expect(service.refreshIfStale()).rejects.toThrow('EACCES')
    expect(claude).toHaveBeenCalledTimes(1)

    vi.setSystemTime(start + 299_000)
    await service.refreshIfStale()
    expect(claude).toHaveBeenCalledTimes(1)
    await expect(service.refresh()).rejects.toThrow('EACCES')
    expect(claude).toHaveBeenCalledTimes(2)

    vi.setSystemTime(start + 598_000)
    await service.refreshIfStale()
    expect(claude).toHaveBeenCalledTimes(2)
    vi.setSystemTime(start + 599_000)
    await expect(service.refreshIfStale()).rejects.toThrow('EACCES')
    expect(claude).toHaveBeenCalledTimes(3)
  } finally {
    service.stop()
  }
})

it('recovers a focused Claude transient failure on backoff and pauses timers while unwatched', async () => {
  const claude = vi.mocked(fetchActiveClaudeRateLimits)
  const codex = vi.mocked(fetchCodexRateLimits)
  let claudeAttempt = 0
  claude.mockImplementation(async () => {
    claudeAttempt += 1
    return claudeAttempt <= 2
      ? {
          provider: 'claude',
          session: null,
          weekly: null,
          updatedAt: Date.now(),
          error: 'Temporary upstream error',
          status: 'error',
          usageMetadata: { failureKind: 'server', source: 'oauth' }
        }
      : reading('claude', 42)
  })
  codex.mockImplementation(async () => reading('codex', 15))
  vi.mocked(fetchGrokRateLimits).mockImplementation(async () => reading('grok', 10))
  vi.mocked(fetchKimiRateLimits).mockImplementation(async () => reading('kimi', 10))

  const service = new RateLimitService()
  let focused = false
  let visible = false
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => visible,
    isMinimized: () => false,
    isFocused: () => focused,
    webContents: { send: vi.fn() }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach uses only the window methods above.
  service.attach(win as unknown as BrowserWindow)
  service.start({ fetchImmediately: false })

  try {
    // Hidden and unfocused: no startup fetch and no idle poll wakes after 1h.
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect((await service.getState()).claude).toBeNull()

    // Showing before focus bootstraps once; focusing admits one immediate retry, then scheduled backoff (60s for streak 2) recovers Claude alone.
    visible = true
    win.emit('show')
    await vi.waitFor(async () => {
      expect(claude).toHaveBeenCalledTimes(1)
      expect((await service.getState()).grok?.session?.usedPercent).toBe(10)
    })
    expect((await service.getState()).claude?.status).toBe('error')
    expect((await service.getState()).codex?.session?.usedPercent).toBe(15)
    expect(codex).toHaveBeenCalledTimes(1)

    focused = true
    win.emit('focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(claude).toHaveBeenCalledTimes(2)
    expect(codex).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(59_999)
    expect(claude).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1)
    expect(claude).toHaveBeenCalledTimes(3)
    expect(codex).toHaveBeenCalledTimes(1)
    expect((await service.getState()).claude?.session?.usedPercent).toBe(42)

    // Blurring stops further background polls even across an hour of idle time.
    focused = false
    win.emit('blur')
    codex.mockImplementation(async () => reading('codex', 99))
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect((await service.getState()).codex?.session?.usedPercent).toBe(15)
  } finally {
    service.stop()
  }
})

it('immediately retries unavailable Codex when its host auth.json appears before MIN_REFETCH_MS', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-codex-cred-watch-'))
  const service = new RateLimitService()
  const codex = vi.mocked(fetchCodexRateLimits)
  service.setCodexHomePathResolver(() => ({ kind: 'ready', codexHomePath: dir }))

  try {
    codex.mockImplementation(async () => ({
      provider: 'codex',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Codex not signed in',
      status: 'unavailable'
    }))
    expect((await service.refresh()).codex?.status).toBe('unavailable')
    expect(codex).toHaveBeenCalledTimes(1)

    // Unchanged missing auth.json stays debounced.
    vi.setSystemTime(start + 10_000)
    await service.refreshIfStale()
    expect(codex).toHaveBeenCalledTimes(1)

    // External `codex login` creates auth.json -> next refreshIfStale recovers immediately.
    writeFileSync(join(dir, 'auth.json'), '{"tokens":{}}')
    codex.mockImplementation(async () => reading('codex', 28))
    vi.setSystemTime(start + 20_000)
    expect((await service.refreshIfStale()).codex?.session?.usedPercent).toBe(28)
    expect(codex).toHaveBeenCalledTimes(2)
  } finally {
    service.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('immediately refetches failing Grok when auth.json rotates even mid-cycle and honors disable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-grok-cred-watch-'))
  const originalGrokHome = process.env.GROK_HOME
  let service: RateLimitService | undefined

  try {
    process.env.GROK_HOME = dir
    writeFileSync(join(dir, 'auth.json'), '{"https://auth.x.ai::client":{"key":"expired"}}')

    service = new RateLimitService()
    const grok = vi.mocked(fetchGrokRateLimits)
    const codex = vi.mocked(fetchCodexRateLimits)
    let grokEnabled = true
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'grok' && !grokEnabled ? 'disabled' : 'enabled'
    )
    codex.mockImplementation(async () => reading('codex', 15))
    vi.mocked(fetchKimiRateLimits).mockImplementation(async () => reading('kimi', 10))

    // Rotate auth.json while Grok's failing read is still waiting on sibling providers in a full cycle.
    const holdCodex = Promise.withResolvers<ProviderRateLimits>()
    const grokFailed = Promise.withResolvers<void>()
    codex.mockImplementationOnce(() => holdCodex.promise)
    grok.mockImplementationOnce(async () => {
      grokFailed.resolve()
      return {
        provider: 'grok',
        session: null,
        weekly: null,
        updatedAt: Date.now(),
        error: 'Grok sign-in expired',
        status: 'error',
        usageMetadata: { failureKind: 'delegated-refresh-required', source: 'oauth' }
      }
    })
    const initialCycle = service.refresh()
    await grokFailed.promise
    writeFileSync(join(dir, 'auth.json'), '{"https://auth.x.ai::client":{"key":"fresh-token-1"}}')
    holdCodex.resolve(reading('codex', 15))
    expect((await initialCycle).grok?.status).toBe('error')
    expect(grok).toHaveBeenCalledTimes(1)

    // The mid-cycle rotation was not swallowed: next refreshIfStale immediately refetches Grok only.
    grok.mockImplementationOnce(async () => reading('grok', 44))
    vi.setSystemTime(start + 10_000)
    const recovered = await service.refreshIfStale()
    expect(recovered.grok?.status).toBe('ok')
    expect(recovered.grok?.session?.usedPercent).toBe(44)
    expect(grok).toHaveBeenCalledTimes(2)
    expect(codex).toHaveBeenCalledTimes(1)

    // While healthy, a subsequent auth.json write does not trigger an extra Grok refetch.
    writeFileSync(join(dir, 'auth.json'), '{"https://auth.x.ai::client":{"key":"fresh-token-22"}}')
    vi.setSystemTime(start + 20_000)
    await service.refreshIfStale()
    expect(grok).toHaveBeenCalledTimes(2)

    // Disabling Grok mid-flight aborts a credential-triggered refetch and keeps the disabled snapshot.
    grok.mockImplementationOnce(async () => ({
      provider: 'grok',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Grok sign-in expired',
      status: 'error'
    }))
    vi.setSystemTime(start + 350_000)
    expect((await service.refresh()).grok?.status).toBe('error')

    const started = Promise.withResolvers<AbortSignal | undefined>()
    const pendingGrok = Promise.withResolvers<ProviderRateLimits>()
    grok.mockImplementationOnce((options) => {
      started.resolve(options?.signal)
      return pendingGrok.promise
    })
    // Distinct byte length guarantees a stat fingerprint change even under coarse filesystem timestamps.
    writeFileSync(
      join(dir, 'auth.json'),
      '{"https://auth.x.ai::client":{"key":"fresh-token-3-rotated"}}'
    )
    vi.setSystemTime(start + 360_000)
    const recovery = service.refreshIfStale()
    const signal = await started.promise
    grokEnabled = false
    service.reconcileProviderUsage()
    expect(signal?.aborted).toBe(true)
    pendingGrok.resolve(reading('grok', 88))
    expect((await recovery).grok?.status).toBe('unavailable')
  } finally {
    service?.stop()
    rmSync(dir, { recursive: true, force: true })
    if (originalGrokHome === undefined) {
      delete process.env.GROK_HOME
    } else {
      process.env.GROK_HOME = originalGrokHome
    }
  }
})

it('shares one Grok recovery read across overlapping refreshes for the same sign-in but still reads a newer sign-in', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-grok-cred-overlap-'))
  const authPath = join(dir, 'auth.json')
  const originalGrokHome = process.env.GROK_HOME
  let service: RateLimitService | undefined

  try {
    process.env.GROK_HOME = dir
    writeFileSync(authPath, '{"https://auth.x.ai::client":{"key":"expired"}}')

    service = new RateLimitService()
    const grok = vi.mocked(fetchGrokRateLimits)
    vi.mocked(fetchCodexRateLimits).mockImplementation(async () => reading('codex', 15))
    vi.mocked(fetchKimiRateLimits).mockImplementation(async () => reading('kimi', 10))
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      isFocused: () => true,
      webContents: { send: vi.fn() }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach uses only the window methods above.
    service.attach(win as unknown as BrowserWindow)

    grok.mockImplementationOnce(async () => ({
      provider: 'grok',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Grok sign-in expired',
      status: 'error',
      usageMetadata: { failureKind: 'delegated-refresh-required', source: 'oauth' }
    }))
    expect((await service.refresh()).grok?.status).toBe('error')
    expect(grok).toHaveBeenCalledTimes(1)

    // Overlapping restore + focus + mobile refreshIfStale for the same sign-in must share one read.
    const firstRecovery = Promise.withResolvers<ProviderRateLimits>()
    const firstStarted = Promise.withResolvers<void>()
    grok
      .mockImplementationOnce(() => {
        firstStarted.resolve()
        return firstRecovery.promise
      })
      .mockImplementationOnce(async () => reading('grok', 99))
    writeFileSync(authPath, '{"https://auth.x.ai::client":{"key":"fresh-signin-1"}}')
    vi.setSystemTime(start + 10_000)

    win.emit('restore')
    win.emit('focus')
    const overlappingA = service.refreshIfStale()
    const overlappingB = service.refreshIfStale()
    await firstStarted.promise
    firstRecovery.resolve(reading('grok', 42))

    const [stateA, stateB] = await Promise.all([overlappingA, overlappingB])
    await vi.advanceTimersByTimeAsync(0)
    expect(stateA.grok?.session?.usedPercent).toBe(42)
    expect(stateB.grok?.session?.usedPercent).toBe(42)
    expect((await service.getState()).grok?.session?.usedPercent).toBe(42)
    expect(grok).toHaveBeenCalledTimes(2)

    // Fail again, then verify a genuinely newer sign-in arriving mid-recovery still runs a fresh read.
    vi.setSystemTime(start + 350_000)
    grok.mockReset().mockImplementationOnce(async () => ({
      provider: 'grok',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Grok sign-in expired again',
      status: 'error'
    }))
    expect((await service.refresh()).grok?.status).toBe('error')
    expect(grok).toHaveBeenCalledTimes(1)

    const secondRecovery = Promise.withResolvers<ProviderRateLimits>()
    const secondStarted = Promise.withResolvers<void>()
    const newerStarted = Promise.withResolvers<void>()
    grok
      .mockImplementationOnce(() => {
        secondStarted.resolve()
        return secondRecovery.promise
      })
      .mockImplementationOnce(async () => {
        newerStarted.resolve()
        return reading('grok', 77)
      })

    writeFileSync(authPath, '{"https://auth.x.ai::client":{"key":"fresh-signin-2-inflight"}}')
    vi.setSystemTime(start + 360_000)
    const inFlightCaller = service.refreshIfStale()
    await secondStarted.promise

    writeFileSync(authPath, '{"https://auth.x.ai::client":{"key":"fresh-signin-3-newer-account"}}')
    const newerSignInCaller = service.refreshIfStale()
    // Joins the exact same pending stat entry, then flushes the microtask queue so the follow-up is queued before #1 settles.
    await readCredentialPathsFingerprint([authPath])
    await vi.advanceTimersByTimeAsync(0)

    secondRecovery.resolve(reading('grok', 66))
    await newerStarted.promise
    await inFlightCaller
    const afterNewerSignIn = await newerSignInCaller
    expect(afterNewerSignIn.grok?.session?.usedPercent).toBe(77)
    expect((await service.getState()).grok?.session?.usedPercent).toBe(77)
    expect(grok).toHaveBeenCalledTimes(3)
  } finally {
    service?.stop()
    rmSync(dir, { recursive: true, force: true })
    if (originalGrokHome === undefined) {
      delete process.env.GROK_HOME
    } else {
      process.env.GROK_HOME = originalGrokHome
    }
  }
})

it('preserves Kimi usage past 30m during delegated-refresh-required and recovers via refreshKimi', async () => {
  const service = new RateLimitService()
  const kimi = vi.mocked(fetchKimiRateLimits)

  try {
    kimi.mockImplementation(async () => ({
      ...reading('kimi', 34),
      weekly: {
        usedPercent: 18,
        windowMinutes: 10_080,
        resetsAt: start + 2 * 24 * 60 * 60 * 1000,
        resetDescription: null
      }
    }))
    expect((await service.refresh()).kimi?.weekly?.usedPercent).toBe(18)

    // After 45m (> 30m generic stale threshold, < 24h long threshold), Kimi's 15m OAuth token expires.
    vi.setSystemTime(start + 45 * 60 * 1000)
    kimi.mockImplementation(async () => ({
      provider: 'kimi',
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: 'Kimi session expired — run kimi on the computer running Orca, then retry usage.',
      status: 'error',
      usageMetadata: { failureKind: 'delegated-refresh-required', source: 'oauth' }
    }))
    const afterExpiry = await service.refresh()
    expect(afterExpiry.kimi?.status).toBe('error')
    expect(afterExpiry.kimi?.weekly?.usedPercent).toBe(18)

    // Explicit refreshKimi forces a fresh Kimi-only check and clears the stale error once token renews.
    kimi.mockImplementation(async () => reading('kimi', 52))
    const refreshed = await service.refreshKimi()
    expect(refreshed.kimi?.status).toBe('ok')
    expect(refreshed.kimi?.session?.usedPercent).toBe(52)
  } finally {
    service.stop()
  }
})
