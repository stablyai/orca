import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchActiveClaudeRateLimits } from '../providers/claude/claude-active-usage-fetch'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import { fetchKimiRateLimits } from '../providers/kimi/kimi-fetcher'
import { RateLimitService } from './rate-limit-service'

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
vi.mock('../providers/codebuddy/codebuddy-credentials', async () => {
  const { createHash } = await import('node:crypto')
  const { readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const FILENAME = 'Tencent-Cloud.coding-copilot.info'
  return {
    CODEBUDDY_CREDENTIAL_FILENAME: FILENAME,
    getCodebuddyAuthDir: () => codebuddyAuthDirHolder.dir,
    codebuddyCredentialWatchPaths: (dir: string | null | undefined) =>
      dir ? [join(dir, FILENAME), dir] : [],
    digestCodebuddyCredential: (raw: string) => createHash('sha256').update(raw).digest('hex'),
    readCodebuddyCredentialDigest: async () => {
      try {
        const raw = await readFile(join(codebuddyAuthDirHolder.dir, FILENAME), 'utf-8')
        return createHash('sha256').update(raw).digest('hex')
      } catch {
        return null
      }
    },
    readCodebuddyCredentials: async () => {
      let raw: string
      try {
        raw = await readFile(join(codebuddyAuthDirHolder.dir, FILENAME), 'utf-8')
      } catch {
        return { status: 'missing' } as const
      }
      const digest = createHash('sha256').update(raw).digest('hex')
      let value: unknown
      try {
        value = JSON.parse(raw)
      } catch {
        return { status: 'error', error: 'CodeBuddy credentials file is invalid', digest } as const
      }
      const auth = (value as Record<string, unknown>).auth
      const account = (value as Record<string, unknown>).account
      const accessToken = auth ? (auth as Record<string, unknown>).accessToken : undefined
      const uid = account ? (account as Record<string, unknown>).uid : undefined
      if (typeof accessToken !== 'string' || !accessToken || typeof uid !== 'string' || !uid) {
        return { status: 'error', error: 'CodeBuddy credentials file is invalid', digest } as const
      }
      const expiresAt =
        typeof (auth as Record<string, unknown>).expiresAt === 'number'
          ? (auth as Record<string, unknown>).expiresAt
          : null
      const refreshExpiresAt =
        typeof (auth as Record<string, unknown>).refreshExpiresAt === 'number'
          ? (auth as Record<string, unknown>).refreshExpiresAt
          : null
      return {
        status: 'ok',
        credentials: {
          accessToken,
          uid,
          domain:
            typeof (auth as Record<string, unknown>).domain === 'string'
              ? ((auth as Record<string, unknown>).domain as string)
              : null,
          expiresAt,
          refreshExpiresAt
        },
        digest
      } as const
    },
    resolveCodebuddyBaseUrl: (domain: string | null | undefined) => {
      const host = domain?.trim().replace(/\.$/, '').toLowerCase() ?? ''
      if (!host || !/^[a-z0-9.-]+$/.test(host)) {
        return null
      }
      const allowed = [
        'codebuddy.cn',
        'codebuddy.ai',
        'workbuddy.cn',
        'copilot.tencent.com',
        'copilot.qq.com'
      ].some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
      return allowed ? `https://${host}` : null
    }
  }
})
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

const NOW = 1_800_000_000_000
const CREDENTIAL_FILENAME = 'Tencent-Cloud.coding-copilot.info'

const authDirs: string[] = []
afterAll(() => authDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

let authDir: string

function writeCredential(marker: string): void {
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
})

afterEach(() => {
  vi.useRealTimers()
})

describe('codebuddy lane rejection lock', () => {
  it('locks the credential version the meter rejected, not a file written mid-request', async () => {
    writeCredential('ONE')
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
    writeCredential('ONE')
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
      // A lock skip is a real async boundary; a couple of macrotask turns must not unlock it.
      await new Promise((resolve) => setTimeout(resolve, 25))
      await new Promise((resolve) => setTimeout(resolve, 25))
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
    writeCredential('ONE')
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
      // Several real macrotask turns: the forced refresh stays queued behind the in-flight read.
      await new Promise((resolve) => setTimeout(resolve, 25))
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(forcedSettled).toBe(false)

      // Stop aborts the in-flight read and resolves the queued waiter with the current snapshot.
      service.stop()
      resolveInflight(new Response('denied', { status: 401 }))
      await vi.waitFor(() => expect(forcedSettled).toBe(true))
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
