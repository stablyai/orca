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
import type { GatedUsageProvider } from './service-types'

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

/**
 * Drives the protected lane entry directly so queue-direction semantics are reachable, and
 * toggles the provider's enable gate to simulate mid-read disable transitions.
 */
class TestExposedService extends RateLimitService {
  private codebuddyEnabledOverride: boolean | null = null
  private abortCodebuddyGate = false

  setCodebuddyEnabled(value: boolean): void {
    this.codebuddyEnabledOverride = value
  }

  /** Simulates the gate's own abort that a real disable transition installs. */
  setCodebuddyGateAborted(value: boolean): void {
    this.abortCodebuddyGate = value
  }

  protected override providerUsageAbortSignal(provider: GatedUsageProvider): AbortSignal {
    const signal = super.providerUsageAbortSignal(provider)
    if (provider === 'codebuddy' && this.abortCodebuddyGate) {
      return AbortSignal.any([signal, AbortSignal.abort()])
    }
    return signal
  }

  callFetchCodebuddyOnly(options: {
    force?: boolean
    ignoreRejectionLock?: boolean
    allowDisabled?: boolean
  }): Promise<void> {
    return this.fetchCodebuddyOnly(options)
  }

  protected override isProviderUsageEnabled(provider: GatedUsageProvider): boolean {
    if (provider === 'codebuddy' && this.codebuddyEnabledOverride !== null) {
      return this.codebuddyEnabledOverride
    }
    return super.isProviderUsageEnabled(provider)
  }
}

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

describe('codebuddy lane queued round authorization', () => {
  it('does not execute or publish an unauthorized round queued behind an authorized one', async () => {
    ;({ authDir } = writeCredential('ONE'))
    let resolveInflight!: (response: Response) => void
    httpFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInflight = resolve
        })
    )

    const service = new TestExposedService()
    try {
      service.setCodebuddyEnabled(true)
      // The user's manual refresh is the authorized round in flight.
      const authorized = service.callFetchCodebuddyOnly({
        force: true,
        ignoreRejectionLock: true,
        allowDisabled: true
      })
      await vi.waitFor(() => expect(httpFetch).toHaveBeenCalledTimes(1))

      // A watcher-style dispatch queues an unauthorized round behind it.
      const unauthorized = service.callFetchCodebuddyOnly({ force: true })

      // The provider disables while both are pending.
      service.setCodebuddyEnabled(false)
      resolveInflight(new Response('denied', { status: 401 }))
      await authorized
      await unauthorized

      // The authorized round publishes by explicit user request…
      const reading = (await service.getState()).codebuddy
      expect(reading?.usageMetadata?.failureKind).toBe('stale-token')
      // …but the unauthorized round never reached the meter.
      expect(httpFetch).toHaveBeenCalledTimes(1)
    } finally {
      service.stop()
    }
  })

  it('executes and records an authorized round queued behind a watcher round', async () => {
    ;({ authDir } = writeCredential('ONE'))
    let resolveInflight!: (response: Response) => void
    httpFetch.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveInflight = resolve
        })
    )

    const service = new TestExposedService()
    try {
      service.setCodebuddyEnabled(true)
      // The watcher round is unauthorized and in flight.
      const watcher = service.callFetchCodebuddyOnly({ force: true })
      await vi.waitFor(() => expect(httpFetch).toHaveBeenCalledTimes(1))

      // The user's manual refresh queues with its own authorization.
      const authorized = service.callFetchCodebuddyOnly({
        force: true,
        ignoreRejectionLock: true,
        allowDisabled: true
      })

      // The provider disables mid-flight.
      service.setCodebuddyEnabled(false)
      resolveInflight(new Response('denied', { status: 401 }))

      // The lane loop runs both rounds sequentially: the watcher round's stale-token result
      // is discarded by the mid-read disable, while the authorized round records its balance.
      httpFetch.mockImplementationOnce(async () => okResponse(42))
      await Promise.all([watcher, authorized])
      expect(httpFetch).toHaveBeenCalledTimes(2)
      const reading = (await service.getState()).codebuddy
      expect(reading?.usageMetadata?.failureKind).not.toBe('stale-token')
      expect(reading?.status).toBe('ok')
      expect(
        reading?.extraUsage && reading.extraUsage.unit === 'credits'
          ? reading.extraUsage.balance
          : null
      ).toBe(42)
    } finally {
      service.stop()
    }
  })
})

describe('codebuddy authorized reads while disabled', () => {
  it('publishes a real balance for an allowDisabled refresh even with an aborted gate', async () => {
    ;({ authDir } = writeCredential('ONE'))

    const service = new TestExposedService()
    try {
      // The provider is disabled: the gate installs its abort, and it stays aborted.
      service.setCodebuddyEnabled(false)
      service.setCodebuddyGateAborted(true)
      httpFetch.mockImplementationOnce(async () => okResponse(42))

      // The user's explicit refresh reads through the disabled state.
      await service.callFetchCodebuddyOnly({
        force: true,
        ignoreRejectionLock: true,
        allowDisabled: true
      })

      const reading = (await service.getState()).codebuddy
      expect(reading?.status).toBe('ok')
      expect(reading?.error).toBeNull()
      expect(
        reading?.extraUsage && reading.extraUsage.unit === 'credits'
          ? reading.extraUsage.balance
          : null
      ).toBe(42)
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
      // Deterministic barrier: refreshCodebuddy runs synchronously to its parked
      // waitForCodebuddyLaneIdle await (the lock check is skipped), and the only settle path
      // is gated on the deferred below — so two microtask turns guarantee it is parked.
      await Promise.resolve()
      await Promise.resolve()
      expect(forcedSettled).toBe(false)

      // Stop resolves the queued waiter independently: the original HTTP promise is still
      // pending here, so the waiter's release cannot have been caused by the read ending.
      service.stop()
      await vi.waitFor(() => expect(forcedSettled).toBe(true))
      expect((await service.getState()).codebuddy?.usageMetadata?.failureKind).not.toBe(
        'stale-token'
      )

      // Only now end the original request; the post-stop guard must keep the state untouched.
      resolveInflight(new Response('denied', { status: 401 }))
      await service.whenCodebuddyLaneSettles()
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
