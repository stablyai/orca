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
import { Store } from '../../persistence/loading-store/store'
import { fixture as delayedStore } from '../../persistence/loading-store/profile-writing/profile-state-delayed-authority-fixture'
import { fetchCodexRateLimits } from '../providers/codex/codex-fetcher'
import {
  chatgptAuth,
  CODEX_PROXY_ENV_KEYS,
  createCodexTestHomeTracker,
  createFakeAppServerChild,
  failingUsageRpcChild,
  usageRpcChild
} from '../providers/codex/codex-app-server-usage.test-fixture'
import { RateLimitService } from './rate-limit-service'

const { homeWithAuth, cleanup } = createCodexTestHomeTracker('codex-retry-cap-')
afterAll(cleanup)

const hostDefault = { accountId: null, runtime: 'host', wslDistro: null } as const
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
  const settings = {
    agentCmdOverrides: { codex: `"${program}" --profile "Usage Fixture"` },
    agentDefaultEnv: {
      codex: { CODEX_HOME: join(home, 'other'), WRAPPER_MODE: 'usage', MISE_OFFLINE: '0' }
    }
  }
  // A frozen profile still allows reads, but rejects all durable mutations.
  const store = new Store({
    dataFile: join(home, 'state.json'),
    serializedState: JSON.stringify({ settings })
  })
  const service = new RateLimitService()
  configureCodexUsage(service, store, {
    prepareForRateLimitFetch: async () => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount: hostDefault
    })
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

it.each([undefined, { ...hostDefault, accountId: 'managed' }])(
  'uses discovery for a shared or managed login (%j) even with a configured command',
  async (readingAccount) => {
    const home = newHome()
    const service = new RateLimitService()
    service.setCodexHomePathResolver(async () => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount
    }))
    service.setCodexHostCommandResolver(async () => ({
      command: 'other-login',
      prefixArgs: [],
      env: {}
    }))
    spawn.mockImplementation(({ program }) => usageRpcChild(program === 'other-login' ? 91 : 12))
    try {
      expect((await service.refreshCodexForUser()).codex?.session?.usedPercent).toBe(12)
    } finally {
      service.stop()
    }
  }
)

it('ignores a tentative host command when its save rolls back', async () => {
  const { store, authority } = await delayedStore()
  const service = new RateLimitService()
  configureCodexUsage(service, store, { prepareForRateLimitFetch: async () => ({ kind: 'skip' }) })
  const gate = authority.pause()
  try {
    const save = store.updateSettingsAndFlush({ agentCmdOverrides: { codex: 'rejected-command' } })
    await gate.started.promise
    expect(store.getSettings().agentCmdOverrides.codex).toBe('rejected-command')
    const lookup = service['codexProbeOptions']({
      homePath: null,
      readingAccount: hostDefault
    }).resolveHostCommand?.()
    authority.failNextWrite()
    gate.finish.resolve()
    await expect(save).rejects.toThrow('profile_state_write_failed')
    await expect(lookup).resolves.toBeNull()
  } finally {
    gate.finish.resolve()
    service.stop()
  }
})

it('redeems and reads back a reset on the selected home even if the usage command is invalid', async () => {
  const home = newHome()
  const service = new RateLimitService()
  service.setCodexHomePathResolver(async () => ({
    kind: 'ready',
    codexHomePath: home,
    readingAccount: hostDefault
  }))
  service.setCodexHostCommandResolver(async () => {
    throw new Error('invalid usage command')
  })
  // The configured command previously rejected this login and held subsequent automatic probes.
  spawn.mockImplementationOnce(() =>
    failingUsageRpcChild(
      'failed to fetch codex rate limits: GET https://chatgpt.com/backend-api/wham/usage failed: 401 Unauthorized'
    )
  )
  await fetchCodexRateLimits({
    codexHomePath: home,
    resolveHostCommand: async () => ({ command: 'old-wrapper', prefixArgs: [], env: {} })
  })
  let consumed: unknown
  spawn
    .mockImplementationOnce(() =>
      createFakeAppServerChild((request, send) => {
        if (request.method === 'initialize') {
          send(JSON.stringify({ id: request.id, result: {} }))
        } else if (request.method === 'account/rateLimitResetCredit/consume') {
          consumed = request.params
          send(JSON.stringify({ id: request.id, result: { outcome: 'alreadyRedeemed' } }))
        }
      })
    )
    .mockImplementation(() => usageRpcChild(17))
  try {
    const result = await service.consumeCodexRateLimitResetCredit({
      target: { runtime: 'host', wslDistro: null },
      codexHomePath: home,
      idempotencyKey: 'existing-reset'
    })
    expect(consumed).toEqual({ idempotencyKey: 'existing-reset' })
    expect(result.outcome).toBe('alreadyRedeemed')
    expect(result.state.codex?.session?.usedPercent).toBe(17)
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
