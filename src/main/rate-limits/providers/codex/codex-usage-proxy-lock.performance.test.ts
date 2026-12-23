import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn } = vi.hoisted(() => ({
  httpFetch: vi.fn(),
  spawn: vi.fn()
}))

vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))
vi.mock(import('../../../codex/history/index/codex-state-db-off-main'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    readCodexStateDbBackfillPendingStateOffMain: async () => 'not-pending'
  }
})

import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import {
  setDefaultProxySessionResolver,
  type ProxySession
} from '../../../network/electron-default-proxy-session'
import { applyProxySettingsToSession } from '../../../network/proxy-settings'
import {
  chatgptAuth,
  CODEX_PROXY_ENV_KEYS,
  createCodexTestHomeTracker,
  failingUsageRpcChild,
  usageRpcChild
} from './codex-app-server-usage.test-fixture'
import { fetchCodexRateLimits } from './codex-fetcher'

const NOW_SECONDS = 1_800_000_000
const NOW_MS = NOW_SECONDS * 1000
const { homeWithAuth, cleanup } = createCodexTestHomeTracker('codex-proxy-lock-perf-')

afterAll(cleanup)

function createProxySession(resolveProxy: ProxySession['resolveProxy']): ProxySession {
  return { resolveProxy, setProxy: vi.fn(async () => {}) }
}

// Guard STA-25437 (regression from #61340): Codex usage refreshes must resolve system proxy
// and release between PAC failover attempts outside the per-home Codex lock, and cache settled
// system-proxy lookups across bursts of refreshes.
describe('Codex usage proxy resolution and home lock perf contract (STA-25437)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW_MS)
    for (const key of CODEX_PROXY_ENV_KEYS) {
      vi.stubEnv(key, '')
    }
    spawn.mockReset()
    httpFetch.mockReset()
    httpFetch.mockImplementation(async () => new Response(JSON.stringify({}), { status: 404 }))
  })

  afterEach(() => {
    setDefaultProxySessionResolver(null)
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('does not hold the Codex home lock while resolving the system proxy', async () => {
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    spawn.mockImplementation(() => usageRpcChild(22))

    let proxyStartedCount = 0
    let markProxyStarted!: () => void
    const proxyStarted = new Promise<void>((resolve) => {
      markProxyStarted = resolve
    })
    let releaseProxy!: (value: string) => void
    const proxyDeferred = new Promise<string>((resolve) => {
      releaseProxy = resolve
    })
    const proxySession = createProxySession(() => {
      proxyStartedCount += 1
      if (proxyStartedCount === 1) {
        markProxyStarted()
      }
      return proxyDeferred
    })
    setDefaultProxySessionResolver(() => proxySession)

    const fetchPromise = fetchCodexRateLimits({ codexHomePath: home })
    let ranWhileProxyPending = false
    let waiterPromise: Promise<void> | null = null
    try {
      await proxyStarted

      let waiterDone = false
      waiterPromise = withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(home), async () => {
        waiterDone = true
      })
      await vi.advanceTimersByTimeAsync(0)
      ranWhileProxyPending = waiterDone
    } finally {
      releaseProxy('DIRECT')
      await fetchPromise
      await waiterPromise
    }

    expect(ranWhileProxyPending).toBe(true)
    const result = await fetchPromise
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(22)
  })

  it('does not hold the Codex home lock while resolving the system proxy on unselected system-default RPC reads', async () => {
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    writeFileSync(join(home, 'config.toml'), 'chatgpt_base_url = "https://codex.example.test/api"')
    spawn.mockImplementation(() => usageRpcChild(31))

    let proxyStartedCount = 0
    let markProxyStarted!: () => void
    const proxyStarted = new Promise<void>((resolve) => {
      markProxyStarted = resolve
    })
    let releaseProxy!: (value: string) => void
    const proxyDeferred = new Promise<string>((resolve) => {
      releaseProxy = resolve
    })
    const proxySession = createProxySession(() => {
      proxyStartedCount += 1
      if (proxyStartedCount === 1) {
        markProxyStarted()
      }
      return proxyDeferred
    })
    setDefaultProxySessionResolver(() => proxySession)

    const fetchPromise = fetchCodexRateLimits({ codexHomePath: home, backendUsageOnly: true })
    let ranWhileProxyPending = false
    let waiterPromise: Promise<void> | null = null
    try {
      await proxyStarted

      let waiterDone = false
      waiterPromise = withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(home), async () => {
        waiterDone = true
      })
      await vi.advanceTimersByTimeAsync(0)
      ranWhileProxyPending = waiterDone
    } finally {
      releaseProxy('DIRECT')
      await fetchPromise
      await waiterPromise
    }

    expect(ranWhileProxyPending).toBe(true)
    const result = await fetchPromise
    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(31)
  })

  it('releases the Codex home lock between PAC failover attempts so queued waiters are not starved', async () => {
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    const proxySession = createProxySession(async () => 'PROXY 127.0.0.1:7899; DIRECT')
    setDefaultProxySessionResolver(() => proxySession)

    const events: string[] = []
    let attemptCount = 0
    let waiterPromise: Promise<void> | null = null

    spawn.mockImplementation((opts: { env?: NodeJS.ProcessEnv }) => {
      attemptCount += 1
      const currentAttempt = attemptCount
      events.push(`attempt-${currentAttempt}:${opts.env?.HTTPS_PROXY || 'direct'}`)

      if (currentAttempt === 1) {
        waiterPromise = withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(home), async () => {
          events.push('concurrent-waiter')
        })
        return failingUsageRpcChild('tcp connect error: connection refused')
      }

      return usageRpcChild(48)
    })

    const result = await fetchCodexRateLimits({ codexHomePath: home })
    expect(waiterPromise).not.toBeNull()
    await waiterPromise

    expect(result.status).toBe('ok')
    expect(result.session?.usedPercent).toBe(48)
    expect(events).toEqual([
      'attempt-1:http://127.0.0.1:7899',
      'concurrent-waiter',
      'attempt-2:direct'
    ])
  })

  it('caches settled system-proxy lookups across bursts of refreshes until TTL expiry or proxy settings change', async () => {
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    spawn.mockImplementation(() => usageRpcChild(19))

    const resolveProxy = vi.fn(async () => 'DIRECT')
    const proxySession = createProxySession(resolveProxy)
    setDefaultProxySessionResolver(() => proxySession)

    await fetchCodexRateLimits({ codexHomePath: home })
    await fetchCodexRateLimits({ codexHomePath: home })
    await fetchCodexRateLimits({ codexHomePath: home })

    // Only the initial refresh probes the two Codex target URLs; burst refreshes reuse cached DIRECT results.
    expect(resolveProxy).toHaveBeenCalledTimes(2)

    // After proxy settings transition, cache is invalidated immediately.
    await applyProxySettingsToSession(proxySession, { httpProxyUrl: '' }, { env: {} })
    resolveProxy.mockClear()

    await fetchCodexRateLimits({ codexHomePath: home })
    expect(resolveProxy).toHaveBeenCalledTimes(2)

    // Advancing past the lookup TTL triggers a fresh system-proxy probe.
    await vi.advanceTimersByTimeAsync(60_000)
    await fetchCodexRateLimits({ codexHomePath: home })
    expect(resolveProxy).toHaveBeenCalledTimes(4)
  })
})
