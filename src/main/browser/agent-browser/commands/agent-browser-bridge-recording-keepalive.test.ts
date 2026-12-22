import type * as Os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentBrowserBridge } from '../agent-browser-bridge'
import { setAgentBrowserUseEnabledResolver } from '../../browser-team-policy'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { runExpectingPageUrl } from '../../cdp/input/browser-expected-page-url'
import {
  answerAgentBrowserCommands,
  mockBrowserManager,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks,
  type ExecFileCallback
} from '../testing/agent-browser-bridge-test-harness'

const mocks = vi.hoisted(() => ({
  exec: vi.fn(),
  fromId: vi.fn(),
  exists: vi.fn(() => false),
  read: vi.fn(() => Buffer.from('')),
  stdin: new Array<string>(),
  proxies: new Array<unknown>()
}))
vi.mock('child_process', () => ({ execFile: mocks.exec }))
vi.mock('fs', () => ({
  existsSync: mocks.exists,
  readFileSync: mocks.read,
  accessSync: vi.fn(),
  chmodSync: vi.fn(),
  constants: { X_OK: 1 }
}))
vi.mock('os', async (original) => ({
  ...(await original<typeof Os>()),
  platform: () => 'darwin',
  arch: () => 'arm64'
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/app', getAppPath: () => '/project', isPackaged: false },
  webContents: { fromId: mocks.fromId }
}))
vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({
  CdpWsProxy: class {
    constructor() {
      mocks.proxies.push(this)
    }
    async start() {
      return 'ws://127.0.0.1:9222'
    }
    async stop() {}
    getPort() {
      return 9222
    }
    pointAtNextNode() {}
  }
}))
overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, mocks.fromId)

// Orca's default agent-browser idle timeout.
const IDLE_MS = 10 * 60_000
const PAGE = 'tab-1'
let commands: string[][] = []
// Answers `record stop`; the default saves the take.
let answerStop: (cb: ExecFileCallback) => void
// Answers `wait`; a test can hold it to keep the page's turn busy.
let answerWait: (cb: ExecFileCallback) => void
// Answers other commands by their first two words, such as `get url`.
let answers: Record<string, (cb: ExecFileCallback) => void> = {}

function pings(): number {
  return commands.filter(([command, what]) => command === 'get' && what === 'url').length
}

function stops(): number {
  return commands.filter(([command, what]) => command === 'record' && what === 'stop').length
}

function reply(cb: ExecFileCallback, data: unknown): void {
  cb(null, JSON.stringify({ success: true, data }), '')
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  resetAgentBrowserBridgeMocks({
    webContentsFromIdMock: mocks.fromId,
    existsSyncMock: mocks.exists,
    readFileSyncMock: mocks.read,
    stdinWrites: mocks.stdin,
    cdpWsProxyInstances: mocks.proxies
  })
  commands = []
  answerStop = (cb) => reply(cb, { path: '/tmp/run.webm', fps: 30, frames: 30 })
  answerWait = (cb) => reply(cb, {})
  answers = {}
  answerAgentBrowserCommands(mocks.exec, mocks.stdin, (command, cb) => {
    commands.push(command)
    if (command[0] === 'record' && command[1] === 'stop') {
      answerStop(cb)
      return
    }
    if (command[0] === 'wait') {
      answerWait(cb)
      return
    }
    const answer = answers[`${command[0]} ${command[1]}`]
    if (answer) {
      answer(cb)
      return
    }
    reply(cb, command[0] === 'record' ? { path: '/tmp/run.webm', fps: 30 } : {})
  })
})

afterEach(() => {
  setAgentBrowserUseEnabledResolver(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function startTake(
  run: (start: () => Promise<unknown>) => Promise<unknown> = (start) => start()
) {
  const bridge = new AgentBrowserBridge(mockBrowserManager())
  bridge.setActiveTab(100)
  await run(() => bridge.exec("record start '/tmp/run.webm'", undefined, PAGE))
  return bridge
}

it('renews an idle take across other page commands until record stop saves it', async () => {
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await bridge.exec('get title', undefined, PAGE)
  await vi.advanceTimersByTimeAsync(2 * IDLE_MS)
  expect(pings()).toBe(2)

  await bridge.exec('record stop', undefined, PAGE)
  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(pings()).toBe(2)
})

const EMFILE: (cb: ExecFileCallback) => void = (cb) =>
  cb(Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' }), '', '')

it('renews on time a take whose stop never reached the helper', async () => {
  answerStop = EMFILE
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(8 * 60_000)
  await expect(bridge.exec('record stop', undefined, PAGE)).rejects.toThrow('EMFILE')

  // The daemon last heard from Orca at minute 0, so it retires at minute 10.
  await vi.advanceTimersByTimeAsync(2 * 60_000 - 1)
  expect(pings()).toBe(1)
})

it('counts a command the helper refused as activity, so renewal waits for it', async () => {
  answers['get title'] = (cb) =>
    cb(new Error('exit 1'), JSON.stringify({ success: false, error: 'No title' }), '')
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(8 * 60_000)
  await expect(bridge.exec('get title', undefined, PAGE)).rejects.toThrow('No title')

  await vi.advanceTimersByTimeAsync(4 * 60_000)
  expect(pings()).toBe(0)
  await vi.advanceTimersByTimeAsync(6 * 60_000)
  expect(pings()).toBe(1)
})

it('tries again shortly when its own hour-limit stop never reached the helper', async () => {
  answerStop = EMFILE
  await startTake()
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(stops()).toBe(1)

  answerStop = (cb) => reply(cb, { path: '/tmp/run.webm', fps: 30, frames: 30 })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(stops()).toBe(2)
  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(stops()).toBe(2)
})

it('gives a take that a lost restart reply may have started its own hour', async () => {
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  answers['record restart'] = EMFILE
  await expect(bridge.exec("record restart '/tmp/next.webm'", undefined, PAGE)).rejects.toThrow()

  // Past the first take's hour: still renewed, not stopped.
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  const renewals = pings()
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect([pings() > renewals, stops()]).toEqual([true, 0])
  // An hour after the restart, the take is stopped and saved.
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(stops()).toBe(1)
})

it('keeps the page session when renewals time out', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const bridge = await startTake()
  answers['get url'] = (cb) => cb(Object.assign(new Error('timed out'), { killed: true }), '', '')
  await vi.advanceTimersByTimeAsync(IDLE_MS + 2 * 60_000)
  expect(pings()).toBeGreaterThanOrEqual(3)

  await bridge.exec('get title', undefined, PAGE)
  expect(mocks.proxies).toHaveLength(1)
})

it('logs once and stops retrying when renewals keep failing', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  await startTake()
  answers['get url'] = EMFILE
  await vi.advanceTimersByTimeAsync(IDLE_MS + 2 * 60_000)
  const attempts = pings()

  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect([pings(), warn.mock.calls.length]).toEqual([attempts, 1])
})

// agent-browser's `batch --json` reply: one entry per step that ran, and exit 1 if one failed.
function batchReply(cb: ExecFileCallback, steps: { command: string[]; success: boolean }[]): void {
  cb(steps.every((step) => step.success) ? null : new Error('exit 1'), JSON.stringify(steps), '')
}

it('gives a take that a batch restarted its own hour', async () => {
  answers['batch --bail'] = (cb) =>
    batchReply(cb, [
      { command: ['get', 'title'], success: true },
      { command: ['record', 'restart', '/tmp/next.webm'], success: true }
    ])
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  await bridge.exec('batch --bail "get title" "record restart /tmp/next.webm"', undefined, PAGE)

  await vi.advanceTimersByTimeAsync(30 * 60_000 + IDLE_MS)
  expect(stops()).toBe(0)
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(stops()).toBe(1)
})

it('keeps the hour of a take when a failed batch step skipped the restart after it', async () => {
  answers['batch --bail'] = (cb) => batchReply(cb, [{ command: ['get', 'title'], success: false }])
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  await bridge.exec('batch --bail "get title" "record restart /tmp/next.webm"', undefined, PAGE)

  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(stops()).toBe(1)
})

it('gives a take that a nested batch may have restarted its own hour', async () => {
  answers['batch batch "record restart /tmp/next.webm"'] = (cb) =>
    batchReply(cb, [{ command: ['batch', 'record restart /tmp/next.webm'], success: true }])
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  await bridge.exec(`batch 'batch "record restart /tmp/next.webm"'`, undefined, PAGE)

  await vi.advanceTimersByTimeAsync(30 * 60_000 + IDLE_MS)
  expect(stops()).toBe(0)
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(stops()).toBe(1)
})

it('gives a take its own hour when a nested batch that may have restarted it failed', async () => {
  answers['batch batch "record restart /tmp/next.webm" "get title"'] = (cb) =>
    batchReply(cb, [
      { command: ['batch', 'record restart /tmp/next.webm', 'get title'], success: false }
    ])
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  await bridge.exec(`batch 'batch "record restart /tmp/next.webm" "get title"'`, undefined, PAGE)

  await vi.advanceTimersByTimeAsync(30 * 60_000 + IDLE_MS)
  expect(stops()).toBe(0)
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(stops()).toBe(1)
})

it('gives a take its own hour when a batch that may have restarted it lost its reply', async () => {
  answers['batch --bail'] = EMFILE
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  await expect(
    bridge.exec('batch --bail "get title" "record restart /tmp/next.webm"', undefined, PAGE)
  ).rejects.toThrow()

  await vi.advanceTimersByTimeAsync(30 * 60_000 + IDLE_MS)
  expect(stops()).toBe(0)
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(stops()).toBe(1)
})

it('counts a batch step whose entry does not say whether it worked as a possible restart', async () => {
  answers['batch --bail'] = (cb) => cb(null, JSON.stringify([{}, {}]), '')
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  await bridge.exec('batch --bail "get title" "record restart /tmp/next.webm"', undefined, PAGE)

  await vi.advanceTimersByTimeAsync(30 * 60_000 + IDLE_MS)
  expect(stops()).toBe(0)
  await vi.advanceTimersByTimeAsync(20 * 60_000)
  expect(stops()).toBe(1)
})

it('stops renewing once the helper answers the stop, even with an error', async () => {
  answerStop = (cb) =>
    cb(
      new Error('exit 1'),
      JSON.stringify({ success: false, error: 'No recording in progress' }),
      ''
    )
  const bridge = await startTake()
  await expect(bridge.exec('record stop', undefined, PAGE)).rejects.toThrow(
    'No recording in progress'
  )

  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(pings()).toBe(0)
})

it('sends nothing for a take that a stop queued ahead of the renewal ended', async () => {
  let finishWait: () => void = () => {}
  answerWait = (cb) => {
    finishWait = () => reply(cb, {})
  }
  const bridge = await startTake()
  // A long wait holds the page's turn; the stop queues behind it, then the renewal behind the stop.
  const waiting = bridge.exec('wait 600000', undefined, PAGE)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  const stopping = bridge.exec('record stop', undefined, PAGE)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  finishWait()
  await Promise.all([waiting, stopping])

  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(pings()).toBe(0)
})

it('stops and saves an agent take at its next renewal once Browser Use is turned off', async () => {
  let allowed = true
  setAgentBrowserUseEnabledResolver(() => allowed)
  await startTake((start) => runWithActiveRpcCaller({ kind: 'local-cli' }, start))
  allowed = false

  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect([pings(), stops()]).toEqual([0, 1])
  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect([pings(), stops()]).toEqual([0, 1])
})

it('still stops a take after Browser Use is off when its first stop failed, even once it is back', async () => {
  let allowed = true
  setAgentBrowserUseEnabledResolver(() => allowed)
  const bridge = await startTake((start) => runWithActiveRpcCaller({ kind: 'local-cli' }, start))
  allowed = false
  answerStop = EMFILE
  // The idle check lands a minute before the daemon would retire.
  await vi.advanceTimersByTimeAsync(IDLE_MS - 60_000)
  expect(stops()).toBe(1)

  answerStop = (cb) => reply(cb, { path: '/tmp/run.webm', fps: 30, frames: 30 })
  allowed = true
  await bridge.exec('get title', undefined, PAGE)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(stops()).toBe(2)
})

it('renews a take started with --expect-url after the page navigates', async () => {
  await startTake()
  const page = mocks.fromId(100)
  // Fake timers drop async context, so run them inside the starting command's URL check, as
  // real timers would.
  await runExpectingPageUrl(
    'https://example.com',
    PAGE,
    () => [page.getURL()],
    async () => {
      await page.loadURL('https://other.test/')
      await vi.advanceTimersByTimeAsync(IDLE_MS)
    }
  )
  expect(pings()).toBe(1)
})

it('stops renewing once the page closes', async () => {
  const bridge = await startTake()
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  await bridge.onPageClosed(PAGE)

  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(pings()).toBe(1)
})

it('stops and saves a take nobody stopped exactly an hour after it started', async () => {
  await startTake()
  await vi.advanceTimersByTimeAsync(60 * 60_000 - 1)
  const renewals = pings()
  expect(renewals).toBeGreaterThan(0)
  expect(stops()).toBe(0)

  await vi.advanceTimersByTimeAsync(1)
  expect(stops()).toBe(1)
  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect([pings(), stops()]).toEqual([renewals, 1])
})
