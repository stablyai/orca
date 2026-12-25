import { writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { httpFetch, spawn, wslHome } = vi.hoisted(() => ({
  httpFetch: vi.fn(),
  spawn: vi.fn(),
  wslHome: '\\\\wsl.localhost\\Ubuntu\\home\\qa\\.codex'
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof FsPromises>()
  return {
    ...fs,
    access: (path: string) =>
      path === join(wslHome, 'auth.json') ? Promise.resolve() : fs.access(path),
    readFile: (path: string, encoding: BufferEncoding) =>
      path === join(wslHome, 'auth.json')
        ? Promise.resolve('{"tokens":{"access_token":"qa-token","account_id":"acct"}}')
        : fs.readFile(path, encoding)
  }
})
vi.mock('../../../network/http-client', () => ({ getMainHttpClient: () => ({ fetch: httpFetch }) }))
vi.mock('../../../worker-thread-child-process/worker-thread-child-process', () => ({
  spawnProcessOnWorkerThread: spawn
}))
vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  blockedWslDistroForPath: async () => null
}))
vi.mock(import('../../../codex/history/index/codex-state-db-off-main'), async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    readCodexStateDbBackfillPendingStateOffMain: async (home: string) =>
      home === wslHome ? 'not-pending' : actual.readCodexStateDbBackfillPendingStateOffMain(home)
  }
})

import { setDefaultProxySessionResolver } from '../../../network/electron-default-proxy-session'
import {
  resolveCodexHomeProcessLockKey,
  withCodexHomeProcessLock
} from '../../../codex-cli/codex-home-process-lock'
import { Store } from '../../../persistence/loading-store/store'
import { configureCodexUsage } from '../../../providers/accounts/configure-codex-usage'
import { RateLimitService } from '../../service/rate-limit-service'
import { consumeCodexRateLimitResetCredit, fetchCodexRateLimits } from './codex-fetcher'
import {
  chatgptAuth,
  createCodexTestHomeTracker,
  createFakeAppServerChild,
  usageRpcChild
} from './codex-app-server-usage.test-fixture'

const { homeWithAuth, cleanup } = createCodexTestHomeTracker('codex-appserver-')
afterAll(cleanup)

const NOW_SECONDS = 1_800_000_000
const NOW_MS = NOW_SECONDS * 1000

afterEach(() => {
  setDefaultProxySessionResolver(null)
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW_MS)
  spawn.mockReset()
  httpFetch.mockReset()
})

it('keeps a quoted host command and profile scoped to the system default login', async () => {
  const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
  const program = join(home, process.platform === 'win32' ? 'Custom Codex.exe' : 'Custom Codex')
  writeFileSync(program, '', { mode: 0o755 })
  const target = { runtime: 'host', wslDistro: null } as const
  const settings = {
    agentCmdOverrides: { codex: `"${program}" --profile "Usage Fixture"` },
    agentDefaultEnv: {
      codex: { CODEX_HOME: join(home, 'other'), WRAPPER_MODE: 'usage', MISE_OFFLINE: '0' }
    }
  }
  const store = new Store({
    dataFile: join(home, 'state.json'),
    serializedState: JSON.stringify({ settings })
  })
  const service = new RateLimitService()
  let accountId: string | null = null
  configureCodexUsage(service, store, {
    prepareForRateLimitFetch: async () => ({
      kind: 'ready',
      codexHomePath: home,
      readingAccount: { ...target, accountId }
    })
  })
  spawn.mockImplementation(({ program: command }) => usageRpcChild(command === program ? 37 : 17))
  const read = () =>
    service.readUsageForRuntimeTarget(
      target,
      ['codex'],
      () => ({ claude: null, codex: accountId }),
      true
    )
  try {
    expect((await read()).codex).toMatchObject({
      accountId: null,
      reading: { session: { usedPercent: 37 } }
    })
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

    accountId = 'managed'
    expect((await read()).codex).toMatchObject({
      accountId: 'managed',
      reading: { session: { usedPercent: 17 } }
    })
  } finally {
    service.stop()
  }
})

it('releases the home lock on cancellation while command lookup is still pending', async () => {
  const codexHomePath = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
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

describe('Codex reset credit redemption via app-server first', () => {
  it('does not fall back to HTTP on -32603 runtime errors even if message mentions unknown method', async () => {
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimitResetCredit/consume') {
          emitStdout(
            JSON.stringify({
              jsonrpc: '2.0',
              id: req.id,
              error: { code: -32603, message: 'internal failure: unknown method upstream' }
            })
          )
        }
      })
    )
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    await expect(
      consumeCodexRateLimitResetCredit({ codexHomePath: home, idempotencyKey: 'key-runtime-err' })
    ).rejects.toThrow('Codex reset failed: internal failure: unknown method upstream')
    expect(httpFetch).not.toHaveBeenCalled()
  })

  it('rejects without HTTP fallback and releases the home lock when app-server exits mid-request', async () => {
    let call = 0
    spawn.mockImplementation(() =>
      createFakeAppServerChild((req, emitStdout, emitClose) => {
        if (req.method === 'initialize') {
          emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} }))
        } else if (req.method === 'account/rateLimitResetCredit/consume') {
          call += 1
          if (call === 1) {
            emitClose(1, null)
          } else {
            emitStdout(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { outcome: 'reset' } }))
          }
        }
      })
    )
    const home = homeWithAuth(chatgptAuth(NOW_SECONDS + 3600))
    await expect(
      consumeCodexRateLimitResetCredit({ codexHomePath: home, idempotencyKey: 'key-crash' })
    ).rejects.toThrow('Codex RPC process exited (exit code 1)')
    expect(httpFetch).not.toHaveBeenCalled()
    await expect(
      consumeCodexRateLimitResetCredit({ codexHomePath: home, idempotencyKey: 'key-crash' })
    ).resolves.toBe('reset')
  })
})
