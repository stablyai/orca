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
vi.mock('electron', () => {
  return {
    app: { getPath: vi.fn(() => '/app'), getAppPath: vi.fn(() => '/project'), isPackaged: false },
    webContents: { fromId: webContentsFromIdMock }
  }
})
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

import { AgentBrowserBridge } from '../agent-browser-bridge'

import {
  answerAgentBrowserCommands,
  mockBrowserManager,
  mockWebContents,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
} from '../testing/agent-browser-bridge-test-harness'

overrideBridgeWebContentsLookup(webContentsFromIdMock)

describe('AgentBrowserBridge', () => {
  let bridge: AgentBrowserBridge

  beforeEach(() => {
    resetAgentBrowserBridgeMocks({
      webContentsFromIdMock,
      existsSyncMock,
      readFileSyncMock,
      stdinWrites,
      cdpWsProxyInstances: CdpWsProxyMock.instances
    })
    bridge = new AgentBrowserBridge(mockBrowserManager())
    bridge.setActiveTab(100)
  })

  it('redacts discovery and navigation replies while delivering the raw private target to its guest', async () => {
    const raw = 'https://kagi.com/search?q=one&token=test-only'
    const wc = mockWebContents(100, raw, raw)
    webContentsFromIdMock.mockReturnValue(wc)
    const manager = mockBrowserManager(new Map([['tab-1', 100]]), new Map(), {
      getBrowserPageLoadError: () => ({
        code: -20,
        description: 'ERR_BLOCKED_BY_CLIENT',
        validatedUrl: raw
      })
    })
    const privateBridge = new AgentBrowserBridge(manager)
    expect(privateBridge.tabList().tabs[0]).toMatchObject({
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one',
      loadError: { validatedUrl: 'https://kagi.com/search?q=one' }
    })
    expect(privateBridge.getPageInfo(undefined, 'tab-1')).toEqual({
      browserPageId: 'tab-1',
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one'
    })
    expect(await privateBridge.goto(raw, undefined, 'tab-1', { reportEffects: false })).toEqual({
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one'
    })
    expect(wc.loadURL).toHaveBeenCalledWith(raw)
    // Stop is not queued and reads the committed page directly, so it needs its own redaction.
    const stop = vi.fn()
    Object.assign(wc, { stop })
    expect(privateBridge.stop(undefined, 'tab-1')).toEqual({
      url: 'https://kagi.com/search?q=one',
      title: 'https://kagi.com/search?q=one'
    })
    expect(stop).toHaveBeenCalled()
  })

  it('keeps target-bearing Kagi failures out of replies but retains ordinary failure diagnostics', async () => {
    const raw = 'https://kagi.com/search?q=one&token=test-only'
    const wc = mockWebContents(100)
    webContentsFromIdMock.mockReturnValue(wc)
    wc.loadURL.mockRejectedValue(new Error(`ERR_BLOCKED_BY_CLIENT (-20) loading '${raw}'`))
    await expect(bridge.goto(raw, undefined, 'tab-1', { reportEffects: false })).rejects.toThrow(
      'Private navigation failed.'
    )
    wc.loadURL.mockRejectedValue(
      Object.assign(new Error(`ERR_BLOCKED_BY_CLIENT loading '${raw}'`), { url: raw })
    )
    await expect(
      bridge.goto('https://example.com/start', undefined, 'tab-1', { reportEffects: false })
    ).rejects.toThrow('Private navigation failed.')
    wc.loadURL.mockRejectedValue(
      new Error('ERR_CONNECTION_REFUSED (-102) loading https://example.com/')
    )
    await expect(
      bridge.goto('https://example.com/', undefined, 'tab-1', { reportEffects: false })
    ).rejects.toThrow('ERR_CONNECTION_REFUSED (-102) loading https://example.com/')
  })

  it('rejects exec batch refs from another tab before a snapshot', async () => {
    const wc1 = mockWebContents(100, 'https://a.example', 'A')
    const wc2 = mockWebContents(200, 'https://b.example', 'B')
    webContentsFromIdMock.mockImplementation((id: number) =>
      id === 100 ? wc1 : id === 200 ? wc2 : null
    )
    answerAgentBrowserCommands(execFileMock, stdinWrites, (command, cb) => {
      if (command[0] === 'snapshot') {
        cb(null, JSON.stringify({ success: true, data: { snapshot: '- button "Save" [ref=e2]' } }))
        return
      }
      if (command[0] === 'batch') {
        cb(
          null,
          JSON.stringify([
            { success: true, result: { snapshot: '- button "Next" [ref=e2]' } },
            { success: true, result: {} }
          ])
        )
        return
      }
      cb(null, JSON.stringify({ success: true, data: {} }))
    })
    const tabBridge = new AgentBrowserBridge(
      mockBrowserManager(
        new Map([
          ['tab-1', 100],
          ['tab-2', 200]
        ])
      )
    )
    tabBridge.setActiveTab(100)
    await tabBridge.exec('snapshot')
    await tabBridge.tabSwitch(1)

    await expect(tabBridge.exec('batch "click @e2" "fill @e3 hello"')).rejects.toMatchObject({
      code: 'browser_stale_ref'
    })
    await expect(tabBridge.exec('batch --bail "fill e3 hello"')).rejects.toMatchObject({
      code: 'browser_stale_ref'
    })
    await expect(tabBridge.exec('batch "click @e2" "snapshot"')).rejects.toMatchObject({
      code: 'browser_stale_ref'
    })
    await expect(tabBridge.exec('batch "snapshot\tx" "click @e2"')).rejects.toMatchObject({
      code: 'browser_stale_ref'
    })
    await expect(tabBridge.exec('batch "snapshot" "click @e2"')).resolves.toEqual([
      { success: true, result: { snapshot: '- button "Next" [ref=e2]' } },
      { success: true, result: {} }
    ])
  })

  it('ignores subframe and aborted did-fail-load during reload and waits for main-frame load completion', async () => {
    const { EventEmitter } = await import('node:events')
    const emitter = new EventEmitter()
    let title = 'Before'
    answerAgentBrowserCommands(execFileMock, stdinWrites, (_command, cb) => {
      cb(null, JSON.stringify({ success: true, data: {} }))
    })
    const wc = Object.assign(mockWebContents(100, 'https://example.com', 'Before'), {
      getTitle: () => title,
      reload: vi.fn(),
      reloadIgnoringCache: vi.fn(),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        emitter.on(event, listener)
      }),
      once: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        emitter.once(event, listener)
      }),
      removeListener: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        emitter.removeListener(event, listener)
      })
    })
    webContentsFromIdMock.mockReturnValue(wc)
    const reloadBridge = new AgentBrowserBridge(mockBrowserManager(new Map([['tab-1', 100]])))

    let settled = false
    const pending = reloadBridge.reload(undefined, 'tab-1').then((res) => {
      settled = true
      return res
    })
    await vi.waitFor(() => expect(wc.reload).toHaveBeenCalledTimes(1))

    // Subframe failure, ERR_ABORTED from a cancelled load, and an outgoing document's did-finish-load
    // before the reload commits must not end the wait early.
    emitter.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://ads.example', false)
    emitter.emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.com/old', true)
    emitter.emit('did-finish-load')
    await Promise.resolve()
    expect(settled).toBe(false)

    title = 'After'
    emitter.emit('did-navigate', {}, 'https://example.com')
    emitter.emit('did-finish-load')
    await expect(pending).resolves.toEqual({ url: 'https://example.com', title: 'After' })
  })

  it('fails immediately with browser_no_tab if the tab is destroyed during reload', async () => {
    const { EventEmitter } = await import('node:events')
    const emitter = new EventEmitter()
    let destroyed = false
    answerAgentBrowserCommands(execFileMock, stdinWrites, (_command, cb) => {
      cb(null, JSON.stringify({ success: true, data: {} }))
    })
    const wc = Object.assign(mockWebContents(100, 'https://example.com', 'Page'), {
      isDestroyed: () => destroyed,
      getURL: () => {
        if (destroyed) {
          throw new Error('Object has been destroyed')
        }
        return 'https://example.com'
      },
      reload: vi.fn(),
      reloadIgnoringCache: vi.fn(),
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        emitter.on(event, listener)
      }),
      once: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        emitter.once(event, listener)
      }),
      removeListener: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        emitter.removeListener(event, listener)
      })
    })
    webContentsFromIdMock.mockReturnValue(wc)
    const reloadBridge = new AgentBrowserBridge(mockBrowserManager(new Map([['tab-1', 100]])))

    const pending = reloadBridge.reload(undefined, 'tab-1')
    await vi.waitFor(() => expect(wc.reload).toHaveBeenCalledTimes(1))

    destroyed = true
    emitter.emit('destroyed')

    await expect(pending).rejects.toMatchObject({ code: 'browser_no_tab' })
  })

  it('queries CDP Network.getCookies for the requested URL instead of active-tab cookies', async () => {
    const wc = mockWebContents(100, 'https://active.example/app')
    let attached = false
    wc.debugger.isAttached.mockImplementation(() => attached)
    wc.debugger.attach.mockImplementation(() => {
      attached = true
    })
    wc.debugger.detach.mockImplementation(() => {
      attached = false
    })
    wc.debugger.sendCommand.mockResolvedValue({
      cookies: [
        {
          name: 'session',
          value: 'tok',
          domain: 'other.example',
          path: '/api',
          expires: 1_800_000_000,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax'
        },
        {
          name: 'plain',
          value: '1',
          domain: 'other.example',
          path: '/'
        }
      ]
    })
    webContentsFromIdMock.mockReturnValue(wc)
    const cookieBridge = new AgentBrowserBridge(mockBrowserManager(new Map([['tab-1', 100]])))

    await expect(
      cookieBridge.cookieGet('https://other.example/api', undefined, 'tab-1')
    ).resolves.toEqual({
      cookies: [
        {
          name: 'session',
          value: 'tok',
          domain: 'other.example',
          path: '/api',
          expires: 1_800_000_000,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax'
        },
        {
          name: 'plain',
          value: '1',
          domain: 'other.example',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: ''
        }
      ]
    })

    expect(wc.debugger.attach).toHaveBeenCalledWith('1.3')
    expect(wc.debugger.sendCommand).toHaveBeenCalledWith(
      'Network.getCookies',
      { urls: ['https://other.example/api'] },
      undefined
    )
    expect(wc.debugger.detach).toHaveBeenCalledTimes(1)
    expect(execFileMock).not.toHaveBeenCalled()

    await expect(cookieBridge.cookieGet('not-a-url', undefined, 'tab-1')).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(
      cookieBridge.cookieGet('javascript:alert(1)', undefined, 'tab-1')
    ).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(wc.debugger.attach).toHaveBeenCalledTimes(1)

    const helperCommands: string[][] = []
    answerAgentBrowserCommands(execFileMock, stdinWrites, (command, cb) => {
      helperCommands.push(command)
      cb(
        null,
        JSON.stringify({
          success: true,
          data: command[0] === 'cookies' ? { cookies: [] } : {}
        })
      )
    })
    await expect(cookieBridge.cookieGet(undefined, undefined, 'tab-1')).resolves.toEqual({
      cookies: []
    })
    expect(helperCommands).toContainEqual(['cookies', 'get'])
  })
})
