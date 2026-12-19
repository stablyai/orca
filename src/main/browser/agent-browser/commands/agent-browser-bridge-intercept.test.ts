import { describe, it, expect, vi, beforeEach } from 'vitest'

const { execFileMock, webContentsFromIdMock, existsSyncMock, readFileSyncMock, stdinWrites } =
  vi.hoisted(() => ({
    execFileMock: vi.fn(),
    webContentsFromIdMock: vi.fn(),
    existsSyncMock: vi.fn(() => false),
    readFileSyncMock: vi.fn(() => Buffer.from('')),
    stdinWrites: new Array<string>()
  }))

vi.mock('child_process', () => ({ execFile: execFileMock }))
vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  readFileSync: readFileSyncMock,
  accessSync: vi.fn(),
  chmodSync: vi.fn(),
  constants: { X_OK: 1 }
}))
vi.mock('os', () => ({ platform: () => 'darwin', arch: () => 'arm64' }))
vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => '/app'), getAppPath: vi.fn(() => '/project'), isPackaged: false },
  webContents: { fromId: webContentsFromIdMock }
}))
const { CdpWsProxyMock } = vi.hoisted(() => {
  const instances: unknown[] = []
  const MockClass = vi.fn().mockImplementation(function (this: Record<string, unknown>) {
    this.start = vi.fn(async () => 'ws://127.0.0.1:9222')
    this.stop = vi.fn(async () => {})
    this.getPort = vi.fn(() => 9222)
    instances.push(this)
  })
  return { CdpWsProxyMock: Object.assign(MockClass, { instances }) }
})
vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({ CdpWsProxy: CdpWsProxyMock }))

import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  answerAgentBrowserCommands,
  mockBrowserManager,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
} from '../testing/agent-browser-bridge-test-harness'

overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, webContentsFromIdMock)

class InspectableBridge extends AgentBrowserBridge {
  interceptState(browserPageId: string): { active?: string[]; pending?: string[] } {
    const sessionName = `orca-tab-${browserPageId}`
    return {
      active: this.sessions.get(sessionName)?.activeInterceptPatterns,
      pending: this.pendingInterceptRestore.get(sessionName)
    }
  }
}

// Reply shapes recorded from agent-browser 0.45.0 `network route|unroute|requests --json`.
function replyFor(command: string[]): unknown {
  if (command[1] === 'route') {
    return { routed: command[2] }
  }
  if (command[1] === 'unroute') {
    return { unrouted: command[2] ?? 'all' }
  }
  if (command[1] === 'requests') {
    return {
      requests: [
        {
          requestId: '81690.14',
          method: 'GET',
          url: 'http://127.0.0.1/a/one.json',
          resourceType: 'Fetch',
          headers: {},
          status: 200
        }
      ]
    }
  }
  return {}
}

const PATTERN_CASES: [string[] | undefined, string[]][] = [
  [
    ['**/a/*', '**/b/*'],
    ['**/a/*', '**/b/*']
  ],
  [undefined, ['**/*']]
]

describe('AgentBrowserBridge request interception', () => {
  let bridge: InspectableBridge
  let commands: string[][]
  let failingRoute: string | undefined

  beforeEach(() => {
    resetAgentBrowserBridgeMocks({
      webContentsFromIdMock,
      existsSyncMock,
      readFileSyncMock,
      stdinWrites,
      cdpWsProxyInstances: CdpWsProxyMock.instances
    })
    commands = []
    failingRoute = undefined
    answerAgentBrowserCommands(execFileMock, stdinWrites, (command, reply) => {
      commands.push(command)
      if (command[1] === 'route' && command[2] === failingRoute) {
        // A batch exits 1 and reports the failed step on stdout.
        reply(
          Object.assign(new Error('Command failed'), { code: 1 }),
          JSON.stringify([{ success: false, error: `Invalid route ${failingRoute}` }])
        )
        return
      }
      reply(null, JSON.stringify([{ success: true, result: replyFor(command) }]))
    })
    bridge = new InspectableBridge(mockBrowserManager())
    bridge.setActiveTab(100)
  })

  const routes = (): string[] =>
    commands.filter((c) => c[0] === 'network' && c[1] === 'route').map((c) => c[2])

  it.each(PATTERN_CASES)('routes %j as %j and reports what it routed', async (patterns, routed) => {
    const result = await bridge.interceptEnable(patterns, undefined, 'tab-1')
    expect(routes()).toEqual(routed)
    expect(result).toEqual({ enabled: true, patterns: routed })
  })

  it.each(PATTERN_CASES)('restores %j as %j after a process swap', async (patterns, routed) => {
    await bridge.interceptEnable(patterns, undefined, 'tab-1')
    commands = []
    await bridge.onProcessSwap('tab-1', 100)
    await bridge.interceptList(undefined, 'tab-1')
    expect(routes()).toEqual(routed)
  })

  it('keeps the routes that succeeded when a later glob fails', async () => {
    failingRoute = '**/b/*'
    await expect(bridge.interceptEnable(['**/a/*', '**/b/*'], undefined, 'tab-1')).rejects.toThrow(
      'Invalid route **/b/*'
    )
    expect(bridge.interceptState('tab-1').active).toEqual(['**/a/*'])
    failingRoute = undefined
    commands = []
    await bridge.onProcessSwap('tab-1', 100)
    await bridge.interceptList(undefined, 'tab-1')
    expect(routes()).toEqual(['**/a/*'])
  })

  it('tracks restored routes and keeps the rest pending when a restore fails', async () => {
    await bridge.interceptEnable(['**/a/*', '**/b/*'], undefined, 'tab-1')
    await bridge.onProcessSwap('tab-1', 100)
    failingRoute = '**/b/*'
    commands = []
    await expect(bridge.interceptList(undefined, 'tab-1')).resolves.toHaveProperty('requests')
    expect(routes()).toEqual(['**/a/*', '**/b/*'])
    expect(bridge.interceptState('tab-1')).toEqual({ active: ['**/a/*'], pending: ['**/b/*'] })
  })

  it('adds a partial enable to the routes already active', async () => {
    await bridge.interceptEnable(['**/a/*'], undefined, 'tab-1')
    failingRoute = '**/c/*'
    await expect(bridge.interceptEnable(['**/b/*', '**/c/*'], undefined, 'tab-1')).rejects.toThrow(
      'Invalid route **/c/*'
    )
    expect(bridge.interceptState('tab-1').active).toEqual(['**/a/*', '**/b/*'])
    await bridge.onProcessSwap('tab-1', 100)
    expect(bridge.interceptState('tab-1').pending).toEqual(['**/a/*', '**/b/*'])
  })

  it('hands restored and still-pending routes to the next swap after a partial restore', async () => {
    await bridge.interceptEnable(['**/a/*', '**/b/*', '**/c/*'], undefined, 'tab-1')
    await bridge.onProcessSwap('tab-1', 100)
    failingRoute = '**/b/*'
    await bridge.interceptList(undefined, 'tab-1')
    expect(bridge.interceptState('tab-1')).toEqual({
      active: ['**/a/*'],
      pending: ['**/b/*', '**/c/*']
    })
    await bridge.onProcessSwap('tab-1', 100)
    expect(bridge.interceptState('tab-1').pending).toEqual(['**/a/*', '**/b/*', '**/c/*'])
  })

  it('hands every route to the successor when a swap lands mid-restore', async () => {
    await bridge.interceptEnable(['**/a/*', '**/b/*'], undefined, 'tab-1')
    await bridge.onProcessSwap('tab-1', 100)
    let swapped: Promise<void> | undefined
    answerAgentBrowserCommands(execFileMock, stdinWrites, (command, reply) => {
      const answer = (): void =>
        reply(null, JSON.stringify([{ success: true, result: replyFor(command) }]))
      if (command[1] === 'route' && command[2] === '**/b/*' && !swapped) {
        swapped = bridge.onProcessSwap('tab-1', 100).then(answer)
        return
      }
      answer()
    })
    await bridge.interceptList(undefined, 'tab-1')
    await swapped
    expect(bridge.interceptState('tab-1').pending).toEqual(['**/a/*', '**/b/*'])
  })

  it('clears every route on disable', async () => {
    await bridge.interceptEnable(['**/a/*', '**/b/*'], undefined, 'tab-1')
    await expect(bridge.interceptDisable(undefined, 'tab-1')).resolves.toEqual({ disabled: true })
    expect(commands.at(-1)).toEqual(['network', 'unroute'])
  })

  it('lists requests with the id agent-browser reports as requestId', async () => {
    const { requests } = await bridge.interceptList(undefined, 'tab-1')
    expect(requests).toEqual([
      expect.objectContaining({
        id: '81690.14',
        method: 'GET',
        url: 'http://127.0.0.1/a/one.json',
        resourceType: 'Fetch'
      })
    ])
  })
})
