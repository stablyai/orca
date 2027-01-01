import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type WebSocket from 'ws'
import { BrowserError } from '../../browser-error'
import {
  clearGuestCdpInputScale,
  submitGuestCdpInputScale
} from '../../cdp/debugger/guest-cdp-input-scale'
import { CdpWsProxy } from '../../cdp/transport/cdp-ws-proxy'
import {
  connect,
  createMockWebContents,
  mockAsWebContents,
  sendAndReceive,
  type MockWebContents
} from '../../cdp/transport/cdp-ws-proxy-test-harness'
import type { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import type { AgentBrowserExecOptions } from '../helper-process/agent-browser-exec-options'
import { AgentBrowserHelperCommands } from '../helper-process/agent-browser-helper-commands'
import { AgentBrowserSession } from '../session-lifecycle/agent-browser-session'
import { AgentBrowserEmulationCommands } from './agent-browser-emulation-commands'

// #76908 STA-34153: streamed browser.setDevice reuses an active proxy client instead of launching an extra get-url helper.

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => null) },
  webContents: { fromId: vi.fn() }
}))

const SESSION_NAME = 'tab-1'
const TAB_ID = 'tab-1'
const GUEST_ID = 100
const IPHONE_15_METRICS = {
  width: 393,
  height: 852,
  deviceScaleFactor: 3,
  mobile: true
}

function commandFromBatchStdin(stdinText?: string): string[] {
  if (!stdinText) {
    return []
  }
  const parsed: unknown = JSON.parse(stdinText)
  if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) {
    return []
  }
  return parsed[0].filter((token): token is string => typeof token === 'string')
}

function batchReply(data: unknown): string {
  return JSON.stringify([{ success: true, result: data }])
}

function waitForClose(ws: WebSocket): Promise<void> {
  if (ws.readyState === ws.CLOSED) {
    return Promise.resolve()
  }
  return new Promise((resolve) => ws.once('close', () => resolve()))
}

describe('AgentBrowserEmulationCommands.setDevice with viewer viewport ownership', () => {
  let mock: MockWebContents
  let guest: Electron.WebContents | undefined
  let proxy: CdpWsProxy | undefined
  let endpoint: string
  let session: AgentBrowserSession
  let sessions: Map<string, AgentBrowserSession>
  let openClients: WebSocket[]
  let setViewportOverride: ReturnType<typeof vi.fn>
  let helperRun: ReturnType<
    typeof vi.fn<
      (sessionName: string, args: string[], options?: AgentBrowserExecOptions) => Promise<string>
    >
  >
  let emulation: AgentBrowserEmulationCommands

  beforeEach(async () => {
    openClients = []
    guest = undefined
    proxy = undefined
    mock = createMockWebContents()
    mock.webContents.getType.mockReturnValue('webview')
    const debuggerEvents = new EventEmitter()
    Object.assign(mock.webContents.debugger, {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        debuggerEvents.on(event, handler)
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        debuggerEvents.once(event, handler)
      }),
      removeListener: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        debuggerEvents.removeListener(event, handler)
      })
    })
    guest = mockAsWebContents(mock, GUEST_ID)

    proxy = new CdpWsProxy(guest, () => () => {})
    endpoint = await proxy.start()
    // Establish real viewer viewport ownership on this embedder-sized webview guest.
    await submitGuestCdpInputScale(guest, 1, async () => {}, { disposed: false })

    session = new AgentBrowserSession(proxy, endpoint, GUEST_ID)
    sessions = new Map([[SESSION_NAME, session]])
    setViewportOverride = vi.fn(async () => true)
    helperRun = vi.fn()

    const helperCommands = new AgentBrowserHelperCommands({
      sessions: {
        destroy: vi.fn(async (name: string) => {
          sessions.delete(name)
        }),
        get: (name: string) => sessions.get(name),
        requireLive: (name: string, expected?: AgentBrowserSession) => {
          const live = sessions.get(name)
          if (!live || (expected && expected !== live)) {
            throw new BrowserError('browser_tab_not_found', `Session ${name} unavailable`)
          }
          return live
        }
      },
      queues: { runningCommand: () => undefined },
      pages: {
        getWebContents: (id: number) => (id === GUEST_ID ? (guest ?? null) : null),
        resolveTabIdSafe: () => TAB_ID
      },
      interceptRoutes: {
        noteLostDisable: vi.fn(),
        recordExec: vi.fn(async () => {}),
        restoreMissing: vi.fn(async () => {})
      },
      refPages: { recordRefPage: vi.fn() },
      helperProcess: { run: helperRun }
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: setDevice only reads guest registration and viewport hold methods.
    const browserManager = {
      getGuestWebContentsId: (pageId: string) => (pageId === TAB_ID ? GUEST_ID : null),
      viewports: {
        setViewportOverride,
        resetAgentViewport: vi.fn(async () => true),
        applyTransientAgentViewport: vi.fn(async () => true)
      }
    } as unknown as BrowserManager

    emulation = new AgentBrowserEmulationCommands({
      assertCommandAdmission: () => {},
      browserManager,
      connectDeviceSession: (name, current) => helperCommands.connectDeviceSession(name, current),
      createPageUnavailableError: (name) =>
        new BrowserError('browser_tab_not_found', `Session ${name} unavailable`),
      enqueueTargetedCommand: async (_worktreeId, _browserPageId, execute) =>
        execute(SESSION_NAME, { browserPageId: TAB_ID, webContentsId: GUEST_ID }),
      execAgentBrowser: <Reply>(
        name: string,
        commandArgs: string[],
        options?: AgentBrowserExecOptions
      ) =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches AgentBrowserBridgeParts executor signature for agent-browser JSON replies.
        helperCommands.exec(name, commandArgs, options) as Promise<Reply>,
      getWebContents: () => guest ?? null,
      requireTargetWebContents: () => guest!,
      resolveCommandTarget: () => ({ browserPageId: TAB_ID, webContentsId: GUEST_ID }),
      sessions: { get: (name: string) => sessions.get(name) }
    })
  })

  afterEach(async () => {
    for (const client of openClients) {
      if (client.readyState !== client.CLOSED) {
        client.close()
        await waitForClose(client)
      }
    }
    if (guest) {
      clearGuestCdpInputScale(guest)
    }
    await proxy?.stop()
  })

  async function openClient(activate: boolean): Promise<WebSocket> {
    const client = await connect(endpoint)
    openClients.push(client)
    if (activate) {
      await sendAndReceive(client, { id: 1, method: 'Target.getTargets' })
    }
    return client
  }

  async function sendDeviceCdpWrites(client: WebSocket): Promise<void> {
    const ua = await sendAndReceive(client, {
      id: 10,
      method: 'Emulation.setUserAgentOverride',
      params: { userAgent: 'iPhone-UA' }
    })
    expect(ua).toMatchObject({ id: 10, result: {} })

    const metrics = await sendAndReceive(client, {
      id: 11,
      method: 'Emulation.setDeviceMetricsOverride',
      params: IPHONE_15_METRICS
    })
    expect(metrics).toMatchObject({ id: 11, result: {} })

    const touch = await sendAndReceive(client, {
      id: 12,
      method: 'Emulation.setTouchEmulationEnabled',
      params: { enabled: true }
    })
    expect(touch).toMatchObject({ id: 12, result: {} })
  }

  it('reuses an active proxy client without launching an extra get-url probe while preserving viewer size', async () => {
    const client = await openClient(true)
    const ran: string[][] = []
    mock.webContents.debugger.sendCommand.mockClear()

    helperRun.mockImplementation(async (_name, _args, options) => {
      const command = commandFromBatchStdin(options?.stdinText)
      ran.push(command)
      if (command[0] === 'set' && command[1] === 'device') {
        await sendDeviceCdpWrites(client)
        return batchReply({ device: command[2] })
      }
      return batchReply({ url: 'https://example.com' })
    })

    await expect(emulation.setDevice('iPhone 15')).resolves.toEqual({ device: 'iPhone 15' })
    await expect(emulation.setDevice('Pixel 7')).resolves.toEqual({ device: 'Pixel 7' })

    expect(ran).toEqual([
      ['set', 'device', 'iPhone 15'],
      ['set', 'device', 'Pixel 7']
    ])
    const sentMethods = mock.webContents.debugger.sendCommand.mock.calls.map(([method]) => method)
    expect(sentMethods).toContain('Emulation.setUserAgentOverride')
    expect(sentMethods).not.toContain('Emulation.setDeviceMetricsOverride')
    expect(sentMethods).not.toContain('Emulation.setTouchEmulationEnabled')
    expect(setViewportOverride).toHaveBeenCalledWith(
      TAB_ID,
      IPHONE_15_METRICS,
      expect.objectContaining({
        source: 'agent',
        device: expect.objectContaining({ live: false })
      })
    )
  })

  it('probes before setDevice when the proxy has no active client, only a version probe, or a closed client', async () => {
    const ran: string[][] = []
    let activeClient: WebSocket | null = null
    let strikesAfterProbe = -1
    session.noteTimeout()

    helperRun.mockImplementation(async (_name, _args, options) => {
      const command = commandFromBatchStdin(options?.stdinText)
      ran.push(command)
      if (command[0] === 'get' && command[1] === 'url') {
        activeClient = await openClient(true)
        session.noteReply()
        return batchReply({ url: 'https://example.com' })
      }
      if (command[0] === 'set' && command[1] === 'device') {
        strikesAfterProbe = session.consecutiveTimeouts
        if (!activeClient) {
          throw new Error('Expected active client before set device')
        }
        await sendDeviceCdpWrites(activeClient)
        return batchReply({ device: command[2] })
      }
      return batchReply({})
    })

    // Cold session: probes once, preserves prior timeout strikes until setDevice answers, then applies device.
    await emulation.setDevice('iPhone 15')
    expect(ran).toEqual([
      ['get', 'url'],
      ['set', 'device', 'iPhone 15']
    ])
    expect(strikesAfterProbe).toBe(1)

    // Client disconnects: next setDevice must probe again to re-establish connection.
    ran.length = 0
    activeClient!.close()
    await waitForClose(activeClient!)
    activeClient = null

    await emulation.setDevice('iPhone 15')
    expect(ran).toEqual([
      ['get', 'url'],
      ['set', 'device', 'iPhone 15']
    ])

    // Replace with a version-probe-only client (never sent an admitted CDP command): must still probe.
    ran.length = 0
    const versionProbeClient = await openClient(false)
    await sendAndReceive(versionProbeClient, { id: 2, method: 'Browser.getVersion' })

    await emulation.setDevice('iPhone 15')
    expect(ran).toEqual([
      ['get', 'url'],
      ['set', 'device', 'iPhone 15']
    ])
  })

  it('propagates non-timeout probe failures instead of swallowing them or mutating the guest', async () => {
    const ran: string[][] = []
    session.noteTimeout()
    mock.webContents.debugger.sendCommand.mockClear()

    helperRun.mockImplementation(async (_name, _args, options) => {
      const command = commandFromBatchStdin(options?.stdinText)
      ran.push(command)
      session.noteReply()
      throw new BrowserError('browser_error', 'helper crashed before connecting')
    })

    await expect(emulation.setDevice('iPhone 15')).rejects.toThrow(
      'helper crashed before connecting'
    )
    expect(ran).toEqual([['get', 'url']])
    expect(session.consecutiveTimeouts).toBe(1)
    expect(mock.webContents.debugger.sendCommand).not.toHaveBeenCalled()
    expect(setViewportOverride).not.toHaveBeenCalled()
  })

  it('fails before setDevice if the probe returns without an active proxy connection or if the session was replaced', async () => {
    const ran: string[][] = []
    mock.webContents.debugger.sendCommand.mockClear()

    helperRun.mockImplementation(async (_name, _args, options) => {
      const command = commandFromBatchStdin(options?.stdinText)
      ran.push(command)
      return batchReply({ url: 'https://example.com' })
    })

    await expect(emulation.setDevice('iPhone 15')).rejects.toMatchObject({
      code: 'browser_error'
    })
    expect(ran).toEqual([['get', 'url']])
    expect(mock.webContents.debugger.sendCommand).not.toHaveBeenCalled()
    expect(setViewportOverride).not.toHaveBeenCalled()

    ran.length = 0
    helperRun.mockImplementation(async (_name, _args, options) => {
      ran.push(commandFromBatchStdin(options?.stdinText))
      await openClient(true)
      sessions.delete(SESSION_NAME)
      return batchReply({ url: 'https://example.com' })
    })

    await expect(emulation.setDevice('iPhone 15')).rejects.toMatchObject({
      code: 'browser_tab_not_found'
    })
    expect(ran).toEqual([['get', 'url']])
    expect(setViewportOverride).not.toHaveBeenCalled()
  })

  it('propagates probe timeout while keeping its timeout strike and preserving viewer state', async () => {
    const ran: string[][] = []
    session.noteTimeout()
    mock.webContents.debugger.sendCommand.mockClear()

    helperRun.mockImplementation(async (_name, _args, options) => {
      ran.push(commandFromBatchStdin(options?.stdinText))
      session.noteTimeout()
      throw options?.timeoutError ?? new BrowserError('browser_timeout', 'timed out')
    })

    await expect(emulation.setDevice('iPhone 15')).rejects.toMatchObject({
      code: 'browser_timeout',
      message: 'Device connection timed out'
    })
    expect(ran).toEqual([['get', 'url']])
    expect(session.consecutiveTimeouts).toBe(2)
    expect(mock.webContents.debugger.sendCommand).not.toHaveBeenCalled()
    expect(setViewportOverride).not.toHaveBeenCalled()
  })

  it('still rejects a replacement client from overriding the viewer viewport during a reused-connection setDevice', async () => {
    await openClient(true)
    const ran: string[][] = []
    mock.webContents.debugger.sendCommand.mockClear()

    helperRun.mockImplementation(async (_name, _args, options) => {
      ran.push(commandFromBatchStdin(options?.stdinText))
      const replacement = await openClient(true)
      const metricsReply = await sendAndReceive(replacement, {
        id: 20,
        method: 'Emulation.setDeviceMetricsOverride',
        params: IPHONE_15_METRICS
      })
      expect(metricsReply).toMatchObject({
        id: 20,
        error: { message: expect.stringContaining('connected viewer controls the page viewport') }
      })
      throw new BrowserError('browser_cdp_error', 'A connected viewer controls the page viewport.')
    })

    await expect(emulation.setDevice('iPhone 15')).rejects.toThrow(
      'A connected viewer controls the page viewport.'
    )
    expect(ran).toEqual([['set', 'device', 'iPhone 15']])
    const sentMethods = mock.webContents.debugger.sendCommand.mock.calls.map(([method]) => method)
    expect(sentMethods).not.toContain('Emulation.setDeviceMetricsOverride')
    expect(setViewportOverride).not.toHaveBeenCalled()
  })
})
