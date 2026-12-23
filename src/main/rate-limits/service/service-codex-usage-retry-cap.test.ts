import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'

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
import { configureCodexUsage } from '../../providers/accounts/configure-codex-usage'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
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

it('launches a usage refresh with the configured executable and profile before the probe flags', async () => {
  const home = newHome()
  const program = join(home, process.platform === 'win32' ? 'Custom Codex.exe' : 'Custom Codex')
  writeFileSync(program, '', { mode: 0o755 })
  const committed = {
    ...getDefaultSettings(home),
    agentCmdOverrides: { codex: `"${program}" --profile "Usage Fixture"` },
    agentDefaultEnv: {
      codex: { CODEX_HOME: join(home, 'other'), WRAPPER_MODE: 'usage', MISE_OFFLINE: '0' }
    }
  }
  let settings = { ...committed, agentCmdOverrides: { codex: 'rejected-command' } }
  const store = {
    getSettings: () => settings,
    async runDurableMutation<T>(read: () => { value: T }) {
      // The earlier command edit fails and rolls back before the queued read.
      settings = committed
      return read().value
    }
  }
  const service = new RateLimitService()
  configureCodexUsage(service, store, {
    prepareForRateLimitFetch: async () => ({ kind: 'ready', codexHomePath: home })
  })
  spawn.mockImplementation(() => usageRpcChild(37))
  try {
    const state = await service.refreshCodexForUser()

    expect(state.codex?.session?.usedPercent).toBe(37)
    const launch = spawn.mock.calls[0][0]
    expect(launch.program).toBe(program)
    expect(launch.args.slice(0, 4)).toEqual([
      '--profile',
      'Usage Fixture',
      '-c',
      'cli_auth_credentials_store=file'
    ])
    expect(launch.args.at(-1)).toBe('app-server')
    expect(launch.env.CODEX_HOME).toBe(home)
    expect(launch.env.WRAPPER_MODE).toBe('usage')
    expect(launch.env.MISE_OFFLINE).toBe('1')
  } finally {
    service.stop()
  }
})

it('releases the home lock on cancellation while command lookup is still pending', async () => {
  const codexHomePath = newHome()
  const controller = new AbortController()
  const started = Promise.withResolvers<void>()
  const lookup = Promise.withResolvers<null>()
  const reading = fetchCodexRateLimits({
    codexHomePath,
    signal: controller.signal,
    resolveHostCommand: () => {
      started.resolve()
      return lookup.promise
    }
  })
  await started.promise
  const next = withCodexHomeProcessLock(resolveCodexHomeProcessLockKey(codexHomePath), async () => {
    lookup.resolve(null)
  })
  controller.abort()

  await next
  expect((await reading).error).toBe('Rate-limit fetch aborted')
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
