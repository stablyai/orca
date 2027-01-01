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
    this.missesFrames = () => false
    instances.push(this)
  })
  return { CdpWsProxyMock: Object.assign(MockClass, { instances }) }
})

vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({
  CdpWsProxy: CdpWsProxyMock
}))
// Fake timers do not reach the promise timers.
vi.mock('node:timers/promises', () => ({
  // ast-grep-ignore: test-no-real-time-wait -- Routes the promise timer to the fake clock.
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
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

vi.mock('../../../runtime/rpc/callers/browser-engine-sidecar-launch', () => ({
  isBrowserEngineSidecarLaunch: () => true
}))

import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import type { RpcCallerIdentity } from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  forwardedPersonInput,
  localSocketRpcCaller
} from '../../../runtime/rpc/callers/sidecar-person-input'
import { AgentBrowserBridge } from '../agent-browser-bridge'
import {
  keepBrowserDocument,
  trackBrowserGuestDocument
} from '../../guest-lifecycle/browser-guest-document'
import { waitForBrowserPageReady } from '../../guest-lifecycle/browser-page-memory'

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

  it('accepts a failed load only when that load became the download', async () => {
    const wc = mockWebContents(100, 'https://example.com/builds', 'Builds')
    webContentsFromIdMock.mockReturnValue(wc)
    const file = 'https://example.com/app.zip'
    const gotoWhileDownloading = (
      url: string | null,
      contents = wc,
      state = 'progressing',
      defaultPrevented = false
    ) => {
      wc.loadURL.mockImplementationOnce(async () => {
        if (url) {
          const item = { getState: () => state, getURL: () => url, getURLChain: () => [url] }
          const event = { defaultPrevented }
          setTimeout(() => wc.session.emit('will-download', event, item, contents), 5)
        }
        throw Object.assign(new Error(`ERR_FAILED (-2) loading '${file}'`), { errno: -2 })
      })
      return bridge.goto(file, undefined, 'tab-1', { reportEffects: false })
    }
    await expect(gotoWhileDownloading(file)).resolves.toEqual({
      url: 'https://example.com/builds',
      title: 'Builds'
    })
    const otherPage = mockWebContents(200)
    for (const failed of [
      gotoWhileDownloading(null),
      gotoWhileDownloading('https://example.com/other.zip'),
      gotoWhileDownloading(file, otherPage),
      gotoWhileDownloading(file, wc, 'cancelled'),
      gotoWhileDownloading(file, wc, 'progressing', true)
    ]) {
      await expect(failed).rejects.toThrow('ERR_FAILED (-2)')
    }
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

  it('does not report a page that never finishes loading as the next one while that commits', async () => {
    vi.useFakeTimers()
    try {
      const { EventEmitter } = await import('node:events')
      const guest = new EventEmitter()
      let url = 'https://example.com/old'
      const wc = Object.assign(guest, mockWebContents(100), {
        getURL: () => url,
        on: guest.on.bind(guest),
        removeListener: guest.removeListener.bind(guest),
        loadURL: vi.fn(() => new Promise<void>(() => {}))
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The tracker uses only the events and state of this guest.
      const stopTracking = trackBrowserGuestDocument(wc as unknown as Electron.WebContents)
      webContentsFromIdMock.mockReturnValue(wc)
      guest.emit('did-navigate')
      guest.emit('dom-ready')
      await vi.advanceTimersByTimeAsync(6_000)

      const settled = vi.fn()
      const next = 'https://example.com/next'
      const pending = bridge.goto(next, undefined, 'tab-1', { reportEffects: false }).then(settled)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(wc.loadURL).toHaveBeenCalledWith(next)
      expect(settled).not.toHaveBeenCalled()

      url = next
      guest.emit('did-navigate')
      guest.emit('dom-ready')
      await vi.advanceTimersByTimeAsync(6_000)
      await pending
      expect(settled).toHaveBeenCalledWith({ url: next, title: 'Example' })
      stopTracking()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a command off the page being left until the next one is usable', async () => {
    vi.useFakeTimers()
    try {
      const { EventEmitter } = await import('node:events')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Readiness uses only the events and state of this guest.
      const guest = Object.assign(new EventEmitter(), {
        id: 100,
        isDestroyed: () => false,
        isLoadingMainFrame: () => true,
        isWaitingForResponse: () => false
      }) as unknown as Electron.WebContents & InstanceType<typeof EventEmitter>
      const stopTracking = trackBrowserGuestDocument(guest)
      guest.emit('did-navigate')
      guest.emit('dom-ready')
      await vi.advanceTimersByTimeAsync(6_000)

      guest.emit('did-start-navigation', {}, 'https://example.com/file', false, true)
      const ready = vi.fn()
      const afterDownload = waitForBrowserPageReady('tab-1', guest).then(ready)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ready).not.toHaveBeenCalled()
      keepBrowserDocument(guest)
      await vi.advanceTimersByTimeAsync(200)
      await afterDownload
      expect(ready).toHaveBeenCalledTimes(1)

      guest.emit('did-start-navigation', {}, 'https://example.com/next', false, true)
      const afterNavigation = waitForBrowserPageReady('tab-1', guest).then(ready)
      await vi.advanceTimersByTimeAsync(1_000)
      guest.emit('did-navigate')
      guest.emit('dom-ready')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(ready).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(5_000)
      await afterNavigation
      expect(ready).toHaveBeenCalledTimes(2)
      stopTracking()
    } finally {
      vi.useRealTimers()
    }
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

  it('returns the cookies of the requested URL, not those of the active tab', async () => {
    const wc = mockWebContents(100, 'https://active.example/app')
    const cookie = { name: 'session', value: 'tok', domain: 'other.example', path: '/api' }
    wc.debugger.sendCommand.mockImplementation(async (method: string, params?: unknown) => ({
      cookies:
        method === 'Network.getCookies' &&
        JSON.stringify(params) === '{"urls":["https://other.example/api"]}'
          ? [cookie]
          : [{ ...cookie, domain: 'active.example' }]
    }))
    webContentsFromIdMock.mockReturnValue(wc)
    const cookieBridge = new AgentBrowserBridge(mockBrowserManager(new Map([['tab-1', 100]])))

    await expect(
      cookieBridge.cookieGet('https://other.example/api', undefined, 'tab-1')
    ).resolves.toEqual({
      cookies: [{ ...cookie, expires: -1, httpOnly: false, secure: false, sameSite: '' }]
    })
    for (const url of ['not-a-url', 'javascript:alert(1)']) {
      await expect(cookieBridge.cookieGet(url, undefined, 'tab-1')).rejects.toMatchObject({
        code: 'invalid_argument'
      })
    }
  })

  const PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'laptop' }
  const AGENT: RpcCallerIdentity = { ...PERSON, agent: true }

  // The caller the browser engine sees for a goto that its server relays.
  function relayed(caller: RpcCallerIdentity): RpcCallerIdentity {
    const personInput = runWithActiveRpcCaller(caller, () => forwardedPersonInput('browser.goto'))
    return localSocketRpcCaller({
      id: '1',
      authToken: '',
      method: 'browser.goto',
      params: { personInput }
    })
  }

  it.each([
    { name: 'the CLI', caller: { kind: 'local-cli' }, named: true },
    { name: 'the CLI over a pairing', caller: AGENT, named: true },
    { name: 'a paired window, which may open a link of a page', caller: PERSON, named: false },
    { name: 'nobody known', caller: undefined, named: false },
    { name: 'a relayed CLI', caller: relayed({ kind: 'local-cli' }), named: true },
    { name: 'a relayed CLI over a pairing', caller: relayed(AGENT), named: true },
    { name: 'a relayed paired window', caller: relayed(PERSON), named: false },
    {
      name: 'an older server that does not say who called',
      caller: localSocketRpcCaller({ id: '1', authToken: '', method: 'browser.goto', params: {} }),
      named: false
    }
  ] satisfies { name: string; caller: RpcCallerIdentity | undefined; named: boolean }[])(
    'lets credentials follow only an address an agent named: $name',
    async ({ caller, named }) => {
      webContentsFromIdMock.mockReturnValue(mockWebContents(100))
      const commanded: string[] = []
      const gotoBridge = new AgentBrowserBridge(
        mockBrowserManager(undefined, undefined, {
          noteCommandedNavigation: (_guest, url) => {
            commanded.push(url)
          }
        })
      )

      await runWithActiveRpcCaller(caller, () =>
        gotoBridge.goto('https://app.example.test/', undefined, 'tab-1', { reportEffects: false })
      )

      expect(commanded).toEqual(named ? ['https://app.example.test/'] : [])
    }
  )
})
