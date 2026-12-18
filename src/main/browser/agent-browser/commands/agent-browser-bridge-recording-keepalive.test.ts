import type * as Os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  answerAgentBrowserCommands,
  mockBrowserManager,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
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

const IDLE_MS = 10 * 60_000
let commands: string[][] = []

function pings(): number {
  return commands.filter(([command, what]) => command === 'get' && what === 'url').length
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
  answerAgentBrowserCommands(mocks.exec, mocks.stdin, (command, cb) => {
    commands.push(command)
    const data = command[0] === 'record' ? { path: '/tmp/run.webm', fps: 30, frames: 30 } : {}
    cb(null, JSON.stringify({ success: true, data }), '')
  })
})

afterEach(() => {
  vi.useRealTimers()
})

async function startIdleTake(): Promise<AgentBrowserBridge> {
  const bridge = new AgentBrowserBridge(mockBrowserManager())
  bridge.setActiveTab(100)
  await bridge.exec("record start '/tmp/run.webm'", undefined, 'tab-1')
  await vi.advanceTimersByTimeAsync(IDLE_MS)
  expect(pings()).toBe(1)
  return bridge
}

it('keeps an idle take alive in the page turn until record stop', async () => {
  const bridge = await startIdleTake()
  await bridge.exec('record stop', undefined, 'tab-1')

  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(pings()).toBe(1)
})

it('keeps the take alive across other commands on the page', async () => {
  const bridge = await startIdleTake()
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  await bridge.exec('get title', undefined, 'tab-1')

  await vi.advanceTimersByTimeAsync(2 * IDLE_MS)
  expect(pings()).toBeGreaterThan(1)
})

it('stops keeping a take alive once its page closes', async () => {
  const bridge = await startIdleTake()
  await bridge.onPageClosed('tab-1')

  await vi.advanceTimersByTimeAsync(3 * IDLE_MS)
  expect(pings()).toBe(1)
})
