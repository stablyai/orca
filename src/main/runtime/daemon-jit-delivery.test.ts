import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { markMacDaemonJitUsable } from '../daemon/executable-host/macos/macos-daemon-jit-usability'
import { setMainHttpClient } from '../network/http-client'
import {
  DAEMON_JIT_RETRY_DELAYS_MS,
  prestageDaemonJitRuntime,
  startDaemonJitDelivery
} from './daemon-jit-delivery'
import * as rollout from './bun-aot-staged-rollout'

const HOUR_MS = 60 * 60 * 1000
let userData = ''
let quit: (() => void)[] = []
let requests: string[] = []
let selection: rollout.DaemonJitSelection = 'on'

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), 'daemon-jit-delivery-'))
  quit = []
  requests = []
  installFakeAppEnvironment({
    getPath: () => userData,
    getVersion: () => '1.4.322',
    onWillQuit: (cleanup) => void quit.push(cleanup)
  })
  setMainHttpClient({
    fetch: async (url) => {
      requests.push(String(url).split('/').slice(-2).join('/'))
      return new Response('Not Found', { status: 404 })
    },
    proxySession: () => null
  })
  vi.spyOn(rollout, 'daemonJitSelection').mockImplementation(() => selection)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  markMacDaemonJitUsable()
  startDaemonJitDelivery()
})

afterEach(async () => {
  for (const cleanup of quit) {
    cleanup()
  }
  setMainHttpClient(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(userData, { recursive: true, force: true })
})

/** Lets real file reads finish between timers. */
async function pass(ms: number): Promise<void> {
  const step = HOUR_MS / 2
  for (let passed = 0; passed < ms; passed += step) {
    await vi.advanceTimersByTimeAsync(step)
    await sleep(20)
  }
}

const asset = (version: string): string =>
  `v${version}/orca-daemon-runtime-${process.platform}-${process.arch}.zst`

it.skipIf(process.platform === 'win32')(
  'neither asks for nor writes anything for an install that is not selected',
  async () => {
    selection = 'off'
    await prestageDaemonJitRuntime('1.4.323')
    await pass(12 * HOUR_MS)
    expect(requests).toEqual([])
    expect(await readdir(userData)).toEqual([])
  }
)

it.skipIf(process.platform === 'win32')(
  'stops asking for a file that never appears, and warns once',
  async () => {
    selection = 'on'
    await prestageDaemonJitRuntime('1.4.323')
    await prestageDaemonJitRuntime('1.4.323')
    expect(requests).toEqual([asset('1.4.323')])
    await pass(16 * HOUR_MS)
    await prestageDaemonJitRuntime('1.4.323')
    const attempts = 1 + DAEMON_JIT_RETRY_DELAYS_MS.length
    expect(requests.filter((url) => url === asset('1.4.323'))).toHaveLength(attempts)
    expect(requests.filter((url) => url === asset('1.4.322'))).toHaveLength(attempts)
    expect(requests).toHaveLength(2 * attempts)
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(2)
  }
)

it.skipIf(process.platform === 'win32')(
  'gives up on an offered version once a newer one is offered',
  async () => {
    selection = 'failed'
    await prestageDaemonJitRuntime('1.4.323')
    await prestageDaemonJitRuntime('1.4.324')
    await pass(2 * HOUR_MS)
    expect(requests.filter((url) => url === asset('1.4.323'))).toHaveLength(1)
    expect(requests.filter((url) => url === asset('1.4.324')).length).toBeGreaterThan(1)
    expect(requests.filter((url) => url === asset('1.4.322'))).toHaveLength(0)
  }
)
