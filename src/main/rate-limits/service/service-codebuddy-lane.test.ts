import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchCodebuddyRateLimits } from '../providers/codebuddy/codebuddy-fetcher'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { RateLimitService } from './rate-limit-service'

const { codebuddyAuthDirHolder } = vi.hoisted(() => ({
  codebuddyAuthDirHolder: { dir: '/nonexistent-codebuddy-auth' }
}))

const { unavailable, okReading, staleReading, deferred } = vi.hoisted(() => {
  const unavailable =
    (provider: ProviderRateLimits['provider']) => async (): Promise<ProviderRateLimits> => ({
      provider,
      session: null,
      weekly: null,
      updatedAt: Date.now(),
      error: null,
      status: 'unavailable'
    })
  const okReading = (balance: number): ProviderRateLimits => ({
    provider: 'codebuddy',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: null,
    status: 'ok',
    extraUsage: {
      unit: 'credits',
      balance,
      unlimited: false,
      enabled: true,
      disabledReason: null,
      resetsAt: null
    }
  })
  const staleReading = (): ProviderRateLimits => ({
    provider: 'codebuddy',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error:
      'CodeBuddy session expired — run codebuddy on the computer running Orca, then retry usage.',
    status: 'error',
    usageMetadata: { failureKind: 'stale-token', source: 'oauth' }
  })
  const deferred = () => {
    let resolve: (value: ProviderRateLimits) => void = () => {}
    const promise = new Promise<ProviderRateLimits>((r) => {
      resolve = r
    })
    return { promise, resolve: (value: ProviderRateLimits) => resolve(value) }
  }
  return { unavailable, okReading, staleReading, deferred }
})

vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: unavailable('opencode-go')
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({ fetchKimiRateLimits: vi.fn() }))
vi.mock('../providers/codebuddy/codebuddy-fetcher', () => ({
  fetchCodebuddyRateLimits: vi.fn()
}))
vi.mock('../providers/codebuddy/codebuddy-credentials', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCodebuddyAuthDir: () => codebuddyAuthDirHolder.dir
}))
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
vi.mock('../providers/copilot/copilot-fetcher', () => ({
  fetchCopilotRateLimits: vi.fn(async () => ({
    configured: false,
    rateLimits: await unavailable('copilot')()
  }))
}))
vi.mock('../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: async () => false
}))
vi.mock('../../minimax/minimax-api-key-store', () => ({ hasMiniMaxApiKey: async () => false }))
vi.mock('../../zcode/zcode-plan-api-key-store', () => ({ hasZcodePlanApiKey: async () => false }))

import { fetchCopilotRateLimits } from '../providers/copilot/copilot-fetcher'

const authDirs: string[] = []
afterAll(() => authDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function credentialHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'codebuddy-lane-'))
  authDirs.push(dir)
  return dir
}

function writeCredential(dir: string, marker: string): void {
  writeFileSync(
    join(dir, 'Tencent-Cloud.coding-copilot.info'),
    JSON.stringify({
      account: { uid: 'SYNTHETIC-UID' },
      auth: {
        accessToken: `SYNTHETIC-TOKEN-${marker}`,
        domain: 'www.codebuddy.cn',
        expiresAt: Date.now() + 86_400_000
      }
    })
  )
}

const NOW = 1_800_000_000_000

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

let authDir: string

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.mocked(fetchCodebuddyRateLimits).mockReset()
  vi.mocked(fetchActiveClaudeRateLimits).mockReset().mockImplementation(unavailable('claude'))
  vi.mocked(fetchCodexRateLimits).mockReset().mockImplementation(unavailable('codex'))
  vi.mocked(fetchKimiRateLimits).mockReset().mockImplementation(unavailable('kimi'))
  vi.mocked(fetchCopilotRateLimits).mockReset()
  authDir = credentialHome()
  codebuddyAuthDirHolder.dir = authDir
})

afterEach(() => {
  vi.useRealTimers()
})

describe('codebuddy lane scheduling', () => {
  it('locks automatic refetches to a rejected credential until the CLI file changes', async () => {
    const home = authDir
    writeCredential(home, 'one')
    vi.mocked(fetchCodebuddyRateLimits).mockImplementation(async () => staleReading())

    const service = new RateLimitService()
    try {
      // First automatic cycle reads and gets the rejection.
      await service.refreshIfStale()
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(1)
      expect((await service.getState()).codebuddy?.usageMetadata?.failureKind).toBe('stale-token')

      // A later automatic cycle must not re-send the same rejected token.
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      await service.refreshIfStale()
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(1)

      // A manual refresh still re-reads, and re-locks after the meter rejects again.
      vi.mocked(fetchCodebuddyRateLimits).mockImplementation(async () => staleReading())
      await service.refreshCodebuddy()
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(2)

      vi.setSystemTime(NOW + 12 * 60 * 1000)
      await service.refreshIfStale()
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(2)

      // The CLI rewrote its own login: the lock releases and the next automatic cycle reads.
      writeCredential(home, 'two')
      vi.setSystemTime(NOW + 18 * 60 * 1000)
      vi.mocked(fetchCodebuddyRateLimits).mockImplementation(async () => okReading(500))
      await service.refreshIfStale()
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(3)
      expect((await service.getState()).codebuddy?.status).toBe('ok')
    } finally {
      service.stop()
    }
  })

  it('waits for a queued forced refresh instead of returning the stale snapshot', async () => {
    const first = deferred()
    vi.mocked(fetchCodebuddyRateLimits)
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => okReading(321))

    const service = new RateLimitService()
    try {
      const kicked = service.refreshIfStale()
      await flushMicrotasks()
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(1)

      // Queue a forced refresh behind the in-flight automatic cycle.
      const forced = service.refreshCodebuddy()
      let forcedSettled = false
      void forced.then(() => {
        forcedSettled = true
      })
      await flushMicrotasks()
      expect(forcedSettled).toBe(false)

      first.resolve(staleReading())
      await kicked
      await forced
      expect(vi.mocked(fetchCodebuddyRateLimits)).toHaveBeenCalledTimes(2)
      const reading = (await service.getState()).codebuddy
      expect(reading?.status).toBe('ok')
      expect(
        reading?.extraUsage && reading.extraUsage.unit === 'credits'
          ? reading.extraUsage.balance
          : null
      ).toBe(321)
    } finally {
      service.stop()
    }
  })
})
