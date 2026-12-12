import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { SwitchAccountCheckResult } from './service-types'

const { httpFetch, spawn } = vi.hoisted(() => ({ httpFetch: vi.fn(), spawn: vi.fn() }))
vi.mock('../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))

import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../codex-cli/codex-home-process-lock'
import { isCodexUsageSignInRequired } from '../../../shared/agent-accounts/codex/codex-auth-errors'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import {
  chatgptAuth,
  CODEX_PROXY_ENV_KEYS,
  createCodexTestHomeTracker,
  failingUsageRpcChild,
  usageRpcChild
} from '../providers/codex/codex-app-server-usage.test-fixture'
import { RateLimitService } from './rate-limit-service'

const { homeWithAuth, cleanup } = createCodexTestHomeTracker('codex-retry-cap-')
afterAll(cleanup)

const NOW_SECONDS = 1_800_000_000
const SIGN_IN_AGAIN =
  'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.'
let nextExpiry = NOW_SECONDS + 3600

/** A ChatGPT home whose bearer no other test shares. */
function newHome(): string {
  return homeWithAuth(chatgptAuth(++nextExpiry))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW_SECONDS * 1000)
  for (const key of CODEX_PROXY_ENV_KEYS) {
    vi.stubEnv(key, '')
  }
  spawn.mockReset()
  httpFetch.mockReset()
  // The direct fallback fails without a status, so only the probe decides each reading.
  httpFetch.mockRejectedValue(new TypeError('fetch failed'))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it('stops probing a rejected login after three checks and replays the last refusal with its time', async () => {
  const home = newHome()
  spawn.mockImplementation(() => failingUsageRpcChild(SIGN_IN_AGAIN))

  const readings: ProviderRateLimits[] = []
  for (let i = 0; i < 5; i++) {
    vi.setSystemTime((NOW_SECONDS + i * 60) * 1000)
    readings.push(await fetchCodexRateLimits({ codexHomePath: home }))
  }

  expect(spawn).toHaveBeenCalledTimes(3)
  expect(readings[4]!.updatedAt).toBe(readings[2]!.updatedAt)
  expect(isCodexUsageSignInRequired(readings[4]!)).toBe(true)
})

it('holds after one explicit upstream 401 reply', async () => {
  const home = newHome()
  spawn.mockImplementation(() =>
    failingUsageRpcChild(
      'failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized; content-type=application/json; body={}'
    )
  )

  await fetchCodexRateLimits({ codexHomePath: home })
  await fetchCodexRateLimits({ codexHomePath: home })

  expect(spawn).toHaveBeenCalledTimes(1)
})

it('answers a held login without queueing behind a busy home lock', async () => {
  const home = newHome()
  spawn.mockImplementation(() => failingUsageRpcChild(SIGN_IN_AGAIN))
  for (let i = 0; i < 3; i++) {
    await fetchCodexRateLimits({ codexHomePath: home })
  }
  const chatSpawn = Promise.withResolvers<void>()
  void withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(home), () => chatSpawn.promise)

  const reading = await fetchCodexRateLimits({ codexHomePath: home })

  expect(isCodexUsageSignInRequired(reading)).toBe(true)
  expect(spawn).toHaveBeenCalledTimes(3)
  chatSpawn.resolve()
})

it('keeps polling through transport failures and recovers when the network returns', async () => {
  const home = newHome()
  const service = new RateLimitService()
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: home }))
  const fetchCodexOnly = () => service['fetchCodexOnly']()
  try {
    spawn.mockImplementation(() =>
      failingUsageRpcChild(
        'error sending request for url (https://chatgpt.com/backend-api/wham/usage)'
      )
    )
    for (let i = 0; i < 3; i++) {
      await fetchCodexOnly()
      expect((await service.getState()).codex?.usageMetadata?.failureKind).toBe('network')
    }

    spawn.mockImplementation(() => usageRpcChild(41))
    await fetchCodexOnly()

    expect(spawn).toHaveBeenCalledTimes(4)
    expect((await service.getState()).codex?.session?.usedPercent).toBe(41)
  } finally {
    service.stop()
  }
})

it('lets a Refresh probe a held login once, then holds it again', async () => {
  const home = newHome()
  const service = new RateLimitService()
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: home }))
  try {
    spawn.mockImplementation(() => failingUsageRpcChild(SIGN_IN_AGAIN))
    for (let i = 0; i < 4; i++) {
      await service['fetchCodexOnly']()
    }
    expect(spawn).toHaveBeenCalledTimes(3)

    await service.refreshCodexForUser()
    expect(spawn).toHaveBeenCalledTimes(4)

    await service['fetchCodexOnly']()
    await service.refreshCodexForTarget(undefined, false)
    expect(spawn).toHaveBeenCalledTimes(4)
  } finally {
    service.stop()
  }
})

it('still reports a held signed-out account as rejected to automatic switching', async () => {
  const home = newHome()
  spawn.mockImplementation(() => failingUsageRpcChild(SIGN_IN_AGAIN))
  const service = new RateLimitService()
  service.setInactiveCodexAccountsResolver(() => [
    { id: 'acct-1', resolveHome: () => ({ kind: 'ready', managedHomePath: home }) }
  ])
  try {
    const results: SwitchAccountCheckResult[] = []
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime((NOW_SECONDS + i * 60) * 1000)
      // A new sign-in time each round makes every switch check read the account again.
      results.push(await service.verifyAccountForSwitch('codex', 'acct-1', i + 1))
    }

    expect(spawn).toHaveBeenCalledTimes(3)
    expect(results[2]).toEqual({ kind: 'rejected', signedOutAt: (NOW_SECONDS + 120) * 1000 })
    expect(results[3]).toEqual(results[2])
  } finally {
    service.stop()
  }
})

it('lets forced inactive and explicit target Codex refreshes retry a held login once, then holds again', async () => {
  const inactiveHome = newHome()
  const targetHome = newHome()
  spawn.mockImplementation(() => failingUsageRpcChild(SIGN_IN_AGAIN))
  const service = new RateLimitService()
  service.setProviderUsagePolicyResolver(() => 'enabled')
  service.setInactiveCodexAccountsResolver(() => [
    { id: 'acct-held', resolveHome: () => ({ kind: 'ready', managedHomePath: inactiveHome }) }
  ])
  service.setCodexHomePathResolver(async () => ({ kind: 'ready', codexHomePath: targetHome }))

  try {
    for (let i = 0; i < 3; i++) {
      await fetchCodexRateLimits({ codexHomePath: inactiveHome })
      await fetchCodexRateLimits({ codexHomePath: targetHome })
    }
    expect(spawn).toHaveBeenCalledTimes(6)

    // Non-forced inactive open must not bypass the hold.
    await service.fetchInactiveCodexAccountsOnOpen(false)
    expect(spawn).toHaveBeenCalledTimes(6)

    // Forced manual inactive refresh gets one bounded retry, then holds again.
    await service.fetchInactiveCodexAccountsOnOpen(true)
    expect(spawn).toHaveBeenCalledTimes(7)
    vi.setSystemTime((NOW_SECONDS + 120) * 1000)
    await service.fetchInactiveCodexAccountsOnOpen(false)
    expect(spawn).toHaveBeenCalledTimes(7)

    // Explicit target read (manual refresh) gets one bounded retry; non-explicit stays held.
    const hostTarget = { runtime: 'host' as const, wslDistro: null }
    await service.readUsageForRuntimeTarget(
      hostTarget,
      ['codex'],
      () => ({ claude: null, codex: null }),
      false
    )
    expect(spawn).toHaveBeenCalledTimes(7)
    await service.readUsageForRuntimeTarget(
      hostTarget,
      ['codex'],
      () => ({ claude: null, codex: null }),
      true
    )
    expect(spawn).toHaveBeenCalledTimes(8)
    await service.readUsageForRuntimeTarget(
      hostTarget,
      ['codex'],
      () => ({ claude: null, codex: null }),
      false
    )
    expect(spawn).toHaveBeenCalledTimes(8)
  } finally {
    service.stop()
  }
})
