import type * as BrowserErrorTypes from '../../browser-error'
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
  const MockClass = vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    _wc: unknown
  ) {
    this._wc = _wc
    this.start = vi.fn(async () => 'ws://127.0.0.1:9222')
    this.stop = vi.fn(async () => {})
    this.getPort = vi.fn(() => 9222)
    instances.push(this)
  })
  return { CdpWsProxyMock: Object.assign(MockClass, { instances }) }
})

vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({
  CdpWsProxy: CdpWsProxyMock
}))
vi.mock('../../browser-error', () => ({
  BrowserError: class BrowserError extends Error {
    code: string
    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
}))
vi.mock('../../cdp/commands/cdp-bridge', async () => {
  const { BrowserError } = await vi.importMock<typeof BrowserErrorTypes>('../../browser-error')
  return { BrowserError }
})

import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
} from '../testing/agent-browser-bridge-test-harness'

overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, webContentsFromIdMock)

describe('AgentBrowserBridgeQueue', () => {
  beforeEach(() => {
    resetAgentBrowserBridgeMocks({
      webContentsFromIdMock,
      existsSyncMock,
      readFileSyncMock,
      stdinWrites,
      cdpWsProxyInstances: CdpWsProxyMock.instances
    })
  })

  it('keeps commands on a replaced session serialized when the prior queue finishes', async () => {
    let releaseFirstLoad: () => void = () => {}
    const firstLoad = new Promise<void>((resolve) => {
      releaseFirstLoad = resolve
    })
    let releaseSecondLoad: () => void = () => {}
    const secondLoad = new Promise<void>((resolve) => {
      releaseSecondLoad = resolve
    })

    const wc1 = mockWebContents(100)
    wc1.loadURL.mockImplementation(() => firstLoad)
    const wc2 = mockWebContents(101)
    wc2.loadURL.mockImplementationOnce(() => secondLoad).mockImplementationOnce(async () => {})

    webContentsFromIdMock.mockImplementation((id: number) => {
      if (id === 100) {
        return wc1
      }
      if (id === 101) {
        return wc2
      }
      return null
    })

    const tabs = new Map<string, number>([['tab-1', 100]])
    const bridge = new AgentBrowserBridge(mockBrowserManager(tabs))

    const cmd1 = bridge.goto('https://example.com/1', undefined, 'tab-1', { reportEffects: false })
    await vi.waitFor(() => expect(wc1.loadURL).toHaveBeenCalledTimes(1))

    // Process swap preserves the page ID and session name while clearing the old queue.
    tabs.set('tab-1', 101)
    await bridge.onProcessSwap('tab-1', 101, 100)

    const cmd2 = bridge.goto('https://example.com/2', undefined, 'tab-1', { reportEffects: false })
    await vi.waitFor(() => expect(wc2.loadURL).toHaveBeenCalledTimes(1))

    // Settling the pre-swap command must not clear the replacement queue's processing guard.
    releaseFirstLoad()
    await cmd1

    const cmd3 = bridge.goto('https://example.com/3', undefined, 'tab-1', { reportEffects: false })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(wc2.loadURL).toHaveBeenCalledTimes(1)

    releaseSecondLoad()
    await Promise.all([cmd2, cmd3])
    expect(wc2.loadURL.mock.calls.map(([url]) => url)).toEqual([
      'https://example.com/2',
      'https://example.com/3'
    ])
  })
})
