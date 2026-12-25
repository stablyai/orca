import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const realPlatform = process.platform
const DAY_MS = 24 * 60 * 60 * 1000
let userData = ''
let quit: (() => void)[] = []
let requests: string[] = []
let selection: rollout.DaemonJitSelection = 'on'

beforeEach(async () => {
  // Only Macs download it.
  Object.defineProperty(process, 'platform', { value: 'darwin' })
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
  Object.defineProperty(process, 'platform', { value: realPlatform })
  setMainHttpClient(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(userData, { recursive: true, force: true })
})

const asset = (version: string): string =>
  `v${version}/orca-daemon-runtime-${process.platform}-${process.arch}.zst`

const requestsFor = (version: string): string[] => requests.filter((url) => url === asset(version))

/** Offering a version again joins the retry that the timers just started. */
async function passThenOffer(ms: number, version: string): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await prestageDaemonJitRuntime(version)
}

it.skipIf(realPlatform === 'win32')(
  'neither asks for nor writes anything for an install that is not selected',
  async () => {
    selection = 'off'
    await prestageDaemonJitRuntime('1.4.323')
    await passThenOffer(DAY_MS, '1.4.323')
    expect(requests).toEqual([])
    expect(await readdir(userData)).toEqual([])
  }
)

it.skipIf(realPlatform === 'win32')(
  'stops asking for a file that never appears, and warns once',
  async () => {
    // The running version's own failure must not stop the next one.
    selection = 'failed'
    await prestageDaemonJitRuntime('1.4.323')
    await prestageDaemonJitRuntime('1.4.323')
    expect(requests).toEqual([asset('1.4.323')])
    for (const [index, delay] of DAEMON_JIT_RETRY_DELAYS_MS.entries()) {
      await passThenOffer(delay, '1.4.323')
      expect(requests).toHaveLength(index + 2)
    }
    await passThenOffer(DAY_MS, '1.4.323')
    expect(requests).toHaveLength(1 + DAEMON_JIT_RETRY_DELAYS_MS.length)
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1)
  }
)

it.skipIf(realPlatform === 'win32')(
  'gives up on an offered version once a newer one is offered',
  async () => {
    selection = 'failed'
    await prestageDaemonJitRuntime('1.4.323')
    await prestageDaemonJitRuntime('1.4.324')
    await passThenOffer(DAEMON_JIT_RETRY_DELAYS_MS[0], '1.4.324')
    expect(requestsFor('1.4.323')).toHaveLength(1)
    expect(requestsFor('1.4.324')).toHaveLength(2)
  }
)
