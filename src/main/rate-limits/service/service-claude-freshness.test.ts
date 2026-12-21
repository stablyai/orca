import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ProviderRateLimits,
  UsageRateLimitFailureKind
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { setMainHttpClient } from '../../network/http-client'
import * as cliVersion from '../../claude/cli-capabilities/claude-hook-event-versions'
import { clearClaudeUsageAdmissionForTests } from '../providers/claude/claude-usage-admission'
import type * as ClaudeOAuthCredentials from '../providers/claude/claude-oauth-credentials'
import { readClaudeOAuthCredentials } from '../providers/claude/claude-oauth-credentials'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { RateLimitService } from './rate-limit-service'
import { DEFAULT_POLL_MS, MIN_REFETCH_MS } from './service-types'

const { okReading, unavailable } = vi.hoisted(() => ({
  okReading: (
    provider: ProviderRateLimits['provider'],
    usedPercent: number
  ): ProviderRateLimits => ({
    provider,
    session: { usedPercent, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok'
  }),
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

vi.mock('../providers/claude/claude-oauth-credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeOAuthCredentials>()),
  readClaudeOAuthCredentials: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: unavailable('opencode-go')
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({ fetchKimiRateLimits: unavailable('kimi') }))
vi.mock('../providers/minimax/minimax-fetcher', () => ({
  fetchMiniMaxRateLimits: unavailable('minimax')
}))
vi.mock('../providers/grok/grok-fetcher', () => ({ fetchGrokRateLimits: unavailable('grok') }))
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

const START = Date.parse('2026-12-20T12:00:00Z')
const HOST = { runtime: 'host' as const, wslDistro: null }
const WSL = { runtime: 'wsl' as const, wslDistro: 'Ubuntu' }

const okResponse = (utilization: number) =>
  new Response(
    JSON.stringify({
      five_hour: { utilization, resets_at: new Date(Date.now() + 3_600_000).toISOString() },
      seven_day: { utilization: 10, resets_at: new Date(Date.now() + 86_400_000).toISOString() }
    }),
    { status: 200, headers: { 'content-type': 'application/json' } }
  )

const errResponse = (status: number, message = '') =>
  new Response(message ? JSON.stringify({ error: { message } }) : '', {
    status,
    headers: { 'content-type': 'application/json' }
  })

function createFocusedWindow(): BrowserWindow & EventEmitter {
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    isFocused: () => true,
    webContents: { send: vi.fn() }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attach uses only these window methods.
  return win as unknown as BrowserWindow & EventEmitter
}

function makeService(enabled: string[] = ['claude', 'codex'], configDir = '/tmp/claude-host') {
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver((p) => (enabled.includes(p) ? 'enabled' : 'disabled'))
  service.setClaudeAuthPreparationResolver(async (target) =>
    target?.runtime === 'wsl'
      ? {
          envPatch: {},
          provenance: 'wsl:Ubuntu:system',
          runtime: 'wsl',
          wslDistro: target.wslDistro ?? 'Ubuntu',
          configDir: '/home/u/.claude'
        }
      : {
          envPatch: { CLAUDE_CONFIG_DIR: configDir },
          provenance: 'profile:acct-1',
          runtime: 'host',
          configDir
        }
  )
  return service
}

describe('RateLimitService Claude held-auth, freshness gate, and queued reuse', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(START)
    clearClaudeUsageAdmissionForTests()
    vi.spyOn(cliVersion, 'probeRecentClaudeCliVersion').mockResolvedValue(null)
    vi.mocked(fetchCodexRateLimits)
      .mockReset()
      .mockImplementation(async () => okReading('codex', 20))
    vi.mocked(readClaudeOAuthCredentials).mockReset().mockResolvedValue({
      token: 'tok-1',
      hasRefreshableCredentials: true,
      source: 'credentials-file'
    })
  })

  afterEach(() => {
    setMainHttpClient(null)
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it.each<{
    kind: UsageRateLimitFailureKind
    setup: () => void
  }>([
    {
      kind: 'stale-token',
      setup: () => {
        setMainHttpClient({
          fetch: async () => errResponse(401, 'expired'),
          proxySession: () => null
        })
      }
    },
    {
      kind: 'missing-credentials',
      setup: () => {
        vi.mocked(readClaudeOAuthCredentials).mockResolvedValue({
          token: 'tok-1',
          hasRefreshableCredentials: false,
          source: 'credentials-file'
        })
        setMainHttpClient({
          fetch: async () => errResponse(401, 'revoked'),
          proxySession: () => null
        })
      }
    },
    {
      kind: 'missing-scope',
      setup: () => {
        setMainHttpClient({
          fetch: async () => errResponse(403, 'missing user:profile scope'),
          proxySession: () => null
        })
      }
    },
    {
      kind: 'usage-unavailable',
      setup: () => {
        setMainHttpClient({
          fetch: async () => errResponse(400, 'bad request'),
          proxySession: () => null
        })
      }
    }
  ])(
    'suppresses 30s retries and focus/recovery churn for Claude $kind until MIN_REFETCH_MS',
    async ({ kind, setup }) => {
      setup()
      const credRead = vi.mocked(readClaudeOAuthCredentials)
      const service = makeService(['claude', 'codex'])
      const win = createFocusedWindow()
      service.attach(win)
      service.start({ fetchImmediately: false })

      try {
        const first = await service.refresh()
        expect(first.claude?.status).toBe('error')
        expect(first.claude?.usageMetadata?.failureKind).toBe(kind)
        const readsAfterFirst = credRead.mock.calls.length

        // 30s, 60s, 2m, and 4m59s: zero scheduled failure retries and zero focus/recovery churn.
        await vi.advanceTimersByTimeAsync(45_000)
        win.emit('focus')
        await service.refreshIfStale()
        expect(service.requestUsageReading('claude')).toBe(false)
        expect(service.requestUsageReading('claude', { notWithinMs: 10_000 })).toBe(false)

        await vi.advanceTimersByTimeAsync(MIN_REFETCH_MS - 45_001)
        win.emit('focus')
        await service.refreshIfStale()
        expect(service.requestUsageReading('claude')).toBe(false)
        expect(credRead).toHaveBeenCalledTimes(readsAfterFirst)

        // At MIN_REFETCH_MS with a rotated token, focus or requestUsageReading recovers Claude alone.
        credRead.mockResolvedValue({
          token: 'tok-rotated',
          hasRefreshableCredentials: true,
          source: 'credentials-file'
        })
        setMainHttpClient({ fetch: async () => okResponse(33), proxySession: () => null })
        await vi.advanceTimersByTimeAsync(1)
        if (kind === 'stale-token') {
          expect(service.requestUsageReading('claude')).toBe(true)
          await vi.waitFor(async () => {
            expect((await service.getState()).claude?.session?.usedPercent).toBe(33)
          })
        } else {
          expect((await service.refreshIfStale()).claude?.session?.usedPercent).toBe(33)
        }
        expect(credRead).toHaveBeenCalledTimes(readsAfterFirst + 1)
      } finally {
        service.stop()
      }
    }
  )

  it('gates fresh Claude during non-forced fetchAll without flipping fetching, while preserving scheduled polls, credential recovery, and original observation time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-claude-fresh-'))
    const credPath = join(dir, '.credentials.json')
    writeFileSync(credPath, '{"v":1}')

    let httpCalls = 0
    let claudePercent = 25
    let claudeStatus = 200
    setMainHttpClient({
      fetch: async () => {
        httpCalls += 1
        return claudeStatus === 200 ? okResponse(claudePercent) : errResponse(claudeStatus)
      },
      proxySession: () => null
    })

    const service = makeService(['claude', 'codex'], dir)
    const authPrep = vi.fn(async () => ({
      envPatch: { CLAUDE_CONFIG_DIR: dir },
      provenance: 'profile:acct-1',
      runtime: 'host' as const,
      configDir: dir
    }))
    service.setClaudeAuthPreparationResolver(authPrep)

    const seenClaudeStatuses: (string | undefined)[] = []
    const unsub = service.onStateChange(({ rateLimits }) => {
      seenClaudeStatuses.push(rateLimits.claude?.status)
    })

    try {
      // T=0: initial refresh populates Claude & Codex.
      expect((await service.refresh()).claude?.session?.usedPercent).toBe(25)
      expect(httpCalls).toBe(1)

      // T=5s: explicit refresh hits 10s admission cache -> original updatedAt (START) must be preserved.
      vi.setSystemTime(START + 5_000)
      expect((await service.refresh()).claude?.updatedAt).toBe(START)
      expect(httpCalls).toBe(1)

      // T=5m00s (< START+5s+5m): cached reuse did not age lastClaudeCheckCompletedAt forward, so stale check runs.
      vi.setSystemTime(START + MIN_REFETCH_MS)
      claudePercent = 30
      expect((await service.refreshIfStale()).claude?.session?.usedPercent).toBe(30)
      expect(httpCalls).toBe(2)

      // T=8m: refresh Claude alone so Claude is fresh (checked at T=8m), while Codex stays at T=5m.
      vi.setSystemTime(START + MIN_REFETCH_MS + 180_000)
      claudePercent = 40
      expect((await service.refreshClaudeForTarget(HOST, true)).claude?.session?.usedPercent).toBe(
        40
      )
      expect(httpCalls).toBe(3)

      // T=10m05s: Codex is stale (>= 5m since T=5m), Claude is fresh (only 2m05s since T=8m).
      // Non-forced refreshIfStale triggers fetchAll, which MUST skip Claude with 0 prep, 0 HTTP, and never flip fetching.
      vi.setSystemTime(START + 2 * MIN_REFETCH_MS + 5_000)
      authPrep.mockClear()
      seenClaudeStatuses.length = 0
      vi.mocked(fetchCodexRateLimits).mockResolvedValueOnce(okReading('codex', 61))
      const afterStaleFull = await service.refreshIfStale()
      expect(afterStaleFull.codex?.session?.usedPercent).toBe(61)
      expect(afterStaleFull.claude?.session?.usedPercent).toBe(40)
      expect(authPrep).not.toHaveBeenCalled()
      expect(httpCalls).toBe(3)
      expect(seenClaudeStatuses).not.toContain('fetching')

      // Due scheduled poll STILL runs Claude even when Claude was checked < 5m ago.
      const releaseViewer = service.addUsageViewer()
      service.start({ fetchImmediately: false })
      try {
        service.setPollingInterval(60_000)
        claudePercent = 55
        await vi.advanceTimersByTimeAsync(60_000)
        await vi.waitFor(async () => {
          expect((await service.getState()).claude?.session?.usedPercent).toBe(55)
        })
        expect(httpCalls).toBe(4)
      } finally {
        releaseViewer()
      }

      // Deferred credential-change recovery: Claude fails with stale-token while Codex is stale (> 5m),
      // then .credentials.json changes 30s later. resetBackoff('claude') clears lastClaudeCheckCompletedAt
      // so the deferred non-forced fetchAll MUST run Claude and recover.
      vi.advanceTimersByTime(DEFAULT_POLL_MS)
      claudeStatus = 401
      expect((await service.refreshClaudeForTarget(HOST, true)).claude?.status).toBe('error')
      const httpBeforeCredChange = httpCalls

      vi.advanceTimersByTime(30_000)
      vi.mocked(readClaudeOAuthCredentials).mockResolvedValue({
        token: 'tok-new-after-file-change',
        hasRefreshableCredentials: true,
        source: 'credentials-file'
      })
      writeFileSync(credPath, '{"v":2,"rotated":true}')
      claudeStatus = 200
      claudePercent = 12
      const recovered = await service.refreshIfStale()
      expect(recovered.claude?.status).toBe('ok')
      expect(recovered.claude?.session?.usedPercent).toBe(12)
      expect(httpCalls).toBe(httpBeforeCredChange + 1)
    } finally {
      unsub()
      service.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('carries queued requestedAt across an 18s sibling delay and keeps same-target generation stable', async () => {
    let baseGets = 0
    const firstBase = Promise.withResolvers<Response>()
    const slowCodex = Promise.withResolvers<ProviderRateLimits>()
    const codexStarted = Promise.withResolvers<void>()
    const baseStarted = Promise.withResolvers<void>()

    setMainHttpClient({
      fetch: async (url) => {
        if (String(url).includes('cedar_ember')) {
          return new Response(JSON.stringify({ grants: [] }), { status: 200 })
        }
        baseGets += 1
        if (baseGets === 1) {
          baseStarted.resolve()
          return firstBase.promise
        }
        return okResponse(99)
      },
      proxySession: () => null
    })
    vi.mocked(fetchCodexRateLimits).mockImplementationOnce(() => {
      codexStarted.resolve()
      return slowCodex.promise
    })

    const service = makeService(['claude', 'codex'])
    try {
      const initial = service.refresh()
      await Promise.all([baseStarted.promise, codexStarted.promise])
      const genBefore = service.getAccountRefreshGenerations()[0]

      // Enqueue both a same-target refreshClaudeForTarget and a forced full refresh while in flight.
      vi.setSystemTime(START + 2_000)
      const sameTarget = service.refreshClaudeForTarget(HOST, false)
      const queuedFull = service.refresh()
      expect(service.getAccountRefreshGenerations()[0]).toBe(genBefore)

      // Base settles at T=3s, but slow Codex keeps the cycle open until T=20s (17s > 10s reuse window!).
      vi.setSystemTime(START + 3_000)
      firstBase.resolve(okResponse(37))
      vi.setSystemTime(START + 20_000)
      slowCodex.resolve(okReading('codex', 45))

      const [r1, r2, r3] = await Promise.all([initial, sameTarget, queuedFull])
      expect(r1.claude?.session?.usedPercent).toBe(37)
      expect(r2.claude?.session?.usedPercent).toBe(37)
      expect(r3.claude?.session?.usedPercent).toBe(37)
      expect(baseGets).toBe(1)

      // Changed-target refreshClaudeForTarget STILL bumps generation and discards the outgoing host fetch.
      vi.setSystemTime(START + 90_000)
      const hostDeferred = Promise.withResolvers<Response>()
      const hostStarted = Promise.withResolvers<void>()
      setMainHttpClient({
        fetch: async () => {
          baseGets += 1
          if (baseGets === 2) {
            hostStarted.resolve()
            return hostDeferred.promise
          }
          return okResponse(14)
        },
        proxySession: () => null
      })

      const genBeforeSwitch = service.getAccountRefreshGenerations()[0]
      const hostInFlight = service.refreshClaudeForTarget(HOST, false)
      await hostStarted.promise
      const wslSwitch = service.refreshClaudeForTarget(WSL, false)
      expect(service.getAccountRefreshGenerations()[0]).toBe(genBeforeSwitch + 1)

      hostDeferred.resolve(okResponse(88))
      await Promise.all([hostInFlight, wslSwitch])
      expect((await service.getState()).claude?.session?.usedPercent).toBe(14)
    } finally {
      service.stop()
    }
  })
})
