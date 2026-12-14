import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { RateLimitService } from './rate-limit-service'
import { getCodebuddyAuthDir } from '../providers/codebuddy/codebuddy-credentials'

const { unavailable, codebuddyAuthDirHolder, httpFetch } = vi.hoisted(() => ({
  codebuddyAuthDirHolder: { dir: '/nonexistent-codebuddy-auth' },
  httpFetch: vi.fn(),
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

// The HTTP boundary is the mock; the real fetcher, real lane and real credential files run below,
// so a meter 401 travels the full chain into the lane's rejection lock.
vi.mock('../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: vi.fn()
}))
vi.mock('../providers/codex/codex-fetcher', () => ({ fetchCodexRateLimits: vi.fn() }))
vi.mock('../providers/opencode-go/opencode-go-usage-source-selection', () => ({
  fetchOpenCodeGoUsage: unavailable('opencode-go')
}))
vi.mock('../providers/kimi/kimi-fetcher', () => ({ fetchKimiRateLimits: vi.fn() }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  homedir: () => codebuddyAuthDirHolder.dir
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

const NOW = 1_800_000_000_000
const CREDENTIAL_FILENAME = 'Tencent-Cloud.coding-copilot.info'

const authDirs: string[] = []
afterAll(() => authDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

let authDir: string

/** Writes the credential where the platform lookup looks: <home>/Library/Application Support/… */
function writeCredential(marker: string): { authDir: string } {
  // The real platform lookup, resolved through the mocked homedir — identical on all three OSes.
  const authDir = getCodebuddyAuthDir()
  mkdirSync(authDir, { recursive: true })
  writeFileSync(
    join(authDir, CREDENTIAL_FILENAME),
    JSON.stringify({
      account: { uid: `SYNTHETIC-UID-${marker}` },
      auth: {
        accessToken: `SYNTHETIC-TOKEN-${marker}`,
        domain: 'www.codebuddy.cn',
        expiresAt: Date.now() + 86_400_000
      }
    })
  )
  return { authDir }
}

function okResponse(balance: number): Response {
  return new Response(
    JSON.stringify({
      code: 0,
      data: {
        Packages: [{ CycleTotalCapacity: '10', CycleRemainCapacity: String(balance) }],
        TotalCredits: String(balance)
      }
    }),
    { status: 200 }
  )
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  httpFetch.mockReset()
  vi.mocked(fetchActiveClaudeRateLimits).mockReset().mockImplementation(unavailable('claude'))
  vi.mocked(fetchCodexRateLimits).mockReset().mockImplementation(unavailable('codex'))
  vi.mocked(fetchKimiRateLimits).mockReset().mockImplementation(unavailable('kimi'))
  authDir = mkdtempSync(join(tmpdir(), 'codebuddy-lane-'))
  authDirs.push(authDir)
  codebuddyAuthDirHolder.dir = authDir
  // Pin the platform roots the real getCodebuddyAuthDir consults, so all three OSes resolve
  // inside the isolated home instead of the machine's real data directories.
  process.env.XDG_DATA_HOME = join(authDir, 'xdg-data')
  process.env.LOCALAPPDATA = join(authDir, 'appdata-local')
})

afterEach(() => {
  delete process.env.XDG_DATA_HOME
  delete process.env.LOCALAPPDATA
  vi.useRealTimers()
})

describe('codebuddy lane rejection lock', () => {
  it('locks the credential version the meter rejected, not a file written mid-request', async () => {
    ;({ authDir } = writeCredential('ONE'))
    let resolveInflight!: (response: Response) => void
    httpFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInflight = resolve
        })
    )

    const service = new RateLimitService()
    try {
      void service.refreshIfStale()
      await vi.waitFor(() => expect(httpFetch).toHaveBeenCalledTimes(1))

      // The CLI rewrites its own login while the old request is still in flight.
      writeCredential('TWO')
      resolveInflight(new Response('denied', { status: 401 }))
      await vi.waitFor(async () => {
        const reading = (await service.getState()).codebuddy
        expect(reading?.usageMetadata?.failureKind).toBe('stale-token')
      })

      // The lock pins the version the request used, so the fresh login is read next cycle.
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      httpFetch.mockImplementationOnce(async () => okResponse(7))
      await service.refreshIfStale()
      await vi.waitFor(async () => {
        const reading = (await service.getState()).codebuddy
        expect(reading?.status).toBe('ok')
      })
      expect(httpFetch).toHaveBeenCalledTimes(2)
      const secondInit = httpFetch.mock.calls[1][1] as { headers: Record<string, string> }
      expect(secondInit.headers.Authorization).toBe('Bearer SYNTHETIC-TOKEN-TWO')
      const reading = (await service.getState()).codebuddy
      expect(
        reading?.extraUsage && reading.extraUsage.unit === 'credits'
          ? reading.extraUsage.balance
          : null
      ).toBe(7)
    } finally {
      service.stop()
    }
  })

  it('does not unlock when an unrelated credential file appears in the same directory', async () => {
    ;({ authDir } = writeCredential('ONE'))
    httpFetch.mockResolvedValueOnce(new Response('denied', { status: 401 }))

    const service = new RateLimitService()
    try {
      await service.refreshIfStale()
      await vi.waitFor(async () => {
        const reading = (await service.getState()).codebuddy
        expect(reading?.usageMetadata?.failureKind).toBe('stale-token')
        // The lock binds to the digest the reading carries, not the directory.
        expect(reading?.usageMetadata?.credentialFingerprint).toBeDefined()
      })
      expect(httpFetch).toHaveBeenCalledTimes(1)

      // A sibling account file changes the directory but not the rejected credential itself.
      writeFileSync(join(authDir, 'another-provider.info'), 'unrelated')
      vi.setSystemTime(NOW + 6 * 60 * 1000)
      await service.refreshIfStale()
      // Awaitable barrier: the detached lane kick has settled, so its skip decision is final.
      await service.whenCodebuddyLaneSettles()
      expect(httpFetch).toHaveBeenCalledTimes(1)

      // Only rewriting the real credential file unlocks automatic reads.
      writeCredential('TWO')
      vi.setSystemTime(NOW + 12 * 60 * 1000)
      httpFetch.mockImplementationOnce(async () => okResponse(9))
      await service.refreshIfStale()
      await vi.waitFor(async () => {
        const reading = (await service.getState()).codebuddy
        expect(reading?.status).toBe('ok')
      })
      expect(httpFetch).toHaveBeenCalledTimes(2)
    } finally {
      service.stop()
    }
  })
})

describe('codebuddy lane stop handling', () => {
  it('releases queued forced refreshes on stop and publishes nothing from the aborted read', async () => {
    ;({ authDir } = writeCredential('ONE'))
    let resolveInflight!: (response: Response) => void
    httpFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInflight = resolve
        })
    )

    const service = new RateLimitService()
    try {
      void service.refreshIfStale()
      await vi.waitFor(() => expect(httpFetch).toHaveBeenCalledTimes(1))

      const forced = service.refreshCodebuddy()
      let forcedSettled = false
      void forced.then(() => {
        forcedSettled = true
      })
      // Awaitable barrier: several real macrotask turns prove the forced refresh stays queued
      // behind the in-flight read without relying on a fixed sleep.
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(forcedSettled).toBe(false)

      // Stop resolves the queued waiter independently: the original HTTP request is still pending.
      service.stop()
      await vi.waitFor(() => expect(forcedSettled).toBe(true))
      expect((await service.getState()).codebuddy?.usageMetadata?.failureKind).not.toBe(
        'stale-token'
      )

      // Only now end the original request; the post-stop guard must keep the state untouched.
      resolveInflight(new Response('denied', { status: 401 }))
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect((await service.getState()).codebuddy?.usageMetadata?.failureKind).not.toBe(
        'stale-token'
      )

      // Post-stop calls are refused outright: no further meter requests, no hang.
      await service.refreshCodebuddy()
      expect(httpFetch).toHaveBeenCalledTimes(1)
    } finally {
      service.stop()
    }
  })
})
