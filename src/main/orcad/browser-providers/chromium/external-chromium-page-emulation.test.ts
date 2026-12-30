import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import { RuntimeBrowserPageRegistry } from '../../../runtime/browser/client-pages/runtime-browser-page-registry'
import { BrowserHostLeaseRegistry } from '../../../runtime/browser-host/leases/browser-host-lease-registry'
import { BrowserHostRequestRegistry } from '../../../runtime/browser-host/leases/browser-host-request-registry'
import { ExternalChromiumBrowserProcess } from './external-chromium-browser-process'
import { ExternalChromiumBrowserSession } from './external-chromium-browser-session'
import type { ExternalChromiumPageCdpSession } from './external-chromium-page-cdp'
import { ExternalChromiumPageEmulation } from './external-chromium-page-emulation'

const CdpRequestSchema = lazyZodSchema(() =>
  z.object({
    id: z.number(),
    method: z.string(),
    params: z.record(z.string(), z.unknown()).optional()
  })
)

function makeCommandHost(): RuntimeBrowserCommandHost {
  const leaseRegistry = new BrowserHostLeaseRegistry({
    authorityRuntimeId: 'rt-1',
    authorityEpoch: 'epoch-1'
  })
  const requestRegistry = new BrowserHostRequestRegistry()
  const pageRegistry = new RuntimeBrowserPageRegistry()
  return {
    getRuntimeId: () => 'rt-1',
    getAgentBrowserBridge: () => null,
    resolveWorkspaceSelector: async (selector) => ({ id: selector }),
    resolveBrowserWorkspace: async (selector) => ({ id: selector }),
    resolveBrowserNetworkExecutionHost: () => ({
      kind: 'native',
      runtimeId: 'rt-1',
      revision: 1
    }),
    getBrowserHostLeaseRegistry: () => leaseRegistry,
    getBrowserHostRequestRegistry: () => requestRegistry,
    getRuntimeBrowserPageRegistry: () => pageRegistry,
    getAuthoritativeWindowId: () => 1,
    getAvailableAuthoritativeWindowId: () => 1,
    getOffscreenBrowserBackend: () => null,
    notifyBrowserPageList: () => {}
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

type SentCommand = { method: string; params: Record<string, unknown> }

function createFakeCdpSession(
  targetId: string,
  sendImpl?: (method: string, params: Record<string, unknown>) => Promise<unknown>
) {
  let open = true
  const sent: SentCommand[] = []
  let closeCount = 0
  const session: ExternalChromiumPageCdpSession = {
    targetId,
    isOpen: () => open,
    close: vi.fn(() => {
      open = false
      closeCount += 1
    }),
    send: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      sent.push({ method, params })
      if (sendImpl) {
        return sendImpl(method, params)
      }
      return {}
    })
  }
  return {
    session,
    sent,
    closeCount: () => closeCount,
    drop: () => {
      open = false
    }
  }
}

describe('ExternalChromiumPageEmulation', () => {
  it('keeps persistent per-page CDP sessions open, composes media features, and closes only when all overrides reset', async () => {
    const created: ReturnType<typeof createFakeCdpSession>[] = []
    const emulation = new ExternalChromiumPageEmulation(async (_session, _browser, pageId) => {
      const fake = createFakeCdpSession(`target-${pageId}`)
      created.push(fake)
      return fake.session
    })

    const stubSession = { run: vi.fn(), runSteps: vi.fn() }
    const stubBrowser = { readTabs: vi.fn(async () => []) }

    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { colorScheme: 'dark' })
    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'active' })
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-1', {
      timezone: 'America/Los_Angeles'
    })
    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'reset' })

    expect(created).toHaveLength(1)
    expect(created[0].session.isOpen()).toBe(true)

    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { reset: true })
    // Timezone is still active, so the persistent CDP session stays open.
    expect(created[0].session.isOpen()).toBe(true)

    await emulation.setTimezone(stubSession, stubBrowser, 'tab-1', { reset: true })
    // Both media and timezone are now cleared, so the persistent session closes cleanly.
    expect(created[0].session.isOpen()).toBe(false)
    expect(created[0].closeCount()).toBe(1)

    expect(created[0].sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: {
          features: [
            { name: 'prefers-color-scheme', value: 'dark' },
            { name: 'forced-colors', value: 'active' }
          ]
        }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }
      },
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: '' }
      }
    ])
  })

  it('rejects invalid timezones, surfaces CDP errors without mutating state, isolates pages, and reapplies after disconnect', async () => {
    const sessionsByPage = new Map<string, ReturnType<typeof createFakeCdpSession>[]>()
    let failNextTimezone = false
    const emulation = new ExternalChromiumPageEmulation(async (_session, _browser, pageId) => {
      const fake = createFakeCdpSession(`target-${pageId}`, async (method) => {
        if (method === 'Emulation.setTimezoneOverride' && failNextTimezone) {
          failNextTimezone = false
          throw new Error('Timezone override failed')
        }
        return {}
      })
      const list = sessionsByPage.get(pageId) ?? []
      list.push(fake)
      sessionsByPage.set(pageId, list)
      return fake.session
    })

    const stubSession = { run: vi.fn(), runSteps: vi.fn() }
    const stubBrowser = { readTabs: vi.fn(async () => []) }

    await expect(
      emulation.setTimezone(stubSession, stubBrowser, 'tab-1', { timezone: 'Invalid/Zone' })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
    expect(sessionsByPage.size).toBe(0)

    failNextTimezone = true
    await expect(
      emulation.setTimezone(stubSession, stubBrowser, 'tab-1', { timezone: 'Asia/Tokyo' })
    ).rejects.toThrow('Timezone override failed')
    // Failed first write must close its newly opened session and not leak state.
    expect(sessionsByPage.get('tab-1')?.[0].session.isOpen()).toBe(false)

    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'active' })
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-1', {
      timezone: 'America/Los_Angeles'
    })
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-2', { timezone: 'UTC' })

    // Simulate a dropped socket on tab-1 before reload/navigation -> reapplies both overrides.
    const tab1Sessions = sessionsByPage.get('tab-1')!
    tab1Sessions.at(-1)!.drop()
    await emulation.reapplyIfDisconnected(stubSession, stubBrowser, 'tab-1')
    const reconnected = sessionsByPage.get('tab-1')!.at(-1)!
    expect(reconnected.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      },
      {
        method: 'Emulation.setTimezoneOverride',
        params: { timezoneId: 'America/Los_Angeles' }
      }
    ])

    // Closing tab-1 closes only tab-1's session; tab-2 remains active.
    emulation.deletePage('tab-1')
    expect(reconnected.session.isOpen()).toBe(false)
    expect(sessionsByPage.get('tab-2')?.[0].session.isOpen()).toBe(true)

    emulation.clear()
    expect(sessionsByPage.get('tab-2')?.[0].session.isOpen()).toBe(false)
  })

  it('closes an untracked replacement CDP session when a setter fails after reconnection while preserving tracked sessions', async () => {
    const sessionsByPage = new Map<string, ReturnType<typeof createFakeCdpSession>[]>()
    let failNextMethod: 'Emulation.setTimezoneOverride' | 'Emulation.setEmulatedMedia' | null = null
    const emulation = new ExternalChromiumPageEmulation(async (_session, _browser, pageId) => {
      const fake = createFakeCdpSession(`target-${pageId}`, async (method) => {
        if (method === failNextMethod) {
          failNextMethod = null
          throw new Error(`CDP failure on ${method}`)
        }
        return {}
      })
      const list = sessionsByPage.get(pageId) ?? []
      list.push(fake)
      sessionsByPage.set(pageId, list)
      return fake.session
    })

    const stubSession = { run: vi.fn(), runSteps: vi.fn() }
    const stubBrowser = { readTabs: vi.fn(async () => []) }

    // Apply forced-colors, disconnect its session, then fail a subsequent timezone write.
    await emulation.setMedia(stubSession, stubBrowser, 'tab-1', { forcedColors: 'active' })
    const initialTab1 = sessionsByPage.get('tab-1')![0]
    initialTab1.drop()

    failNextMethod = 'Emulation.setTimezoneOverride'
    await expect(
      emulation.setTimezone(stubSession, stubBrowser, 'tab-1', {
        timezone: 'America/Los_Angeles'
      })
    ).rejects.toThrow('CDP failure on Emulation.setTimezoneOverride')

    // The replacement session opened during reconnection must be closed instead of leaked.
    const leakedCandidate1 = sessionsByPage.get('tab-1')![1]
    expect(leakedCandidate1.session.isOpen()).toBe(false)
    expect(leakedCandidate1.closeCount()).toBe(1)

    // Stored forced-colors remains intact and reapplies cleanly on reconnect.
    await emulation.reapplyIfDisconnected(stubSession, stubBrowser, 'tab-1')
    const trackedTab1 = sessionsByPage.get('tab-1')![2]
    expect(trackedTab1.session.isOpen()).toBe(true)
    expect(trackedTab1.sent).toEqual([
      {
        method: 'Emulation.setEmulatedMedia',
        params: { features: [{ name: 'forced-colors', value: 'active' }] }
      }
    ])

    // When a command fails on an already-tracked open session, keep that session open.
    failNextMethod = 'Emulation.setTimezoneOverride'
    await expect(
      emulation.setTimezone(stubSession, stubBrowser, 'tab-1', {
        timezone: 'America/Los_Angeles'
      })
    ).rejects.toThrow('CDP failure on Emulation.setTimezoneOverride')
    expect(trackedTab1.session.isOpen()).toBe(true)
    expect(trackedTab1.closeCount()).toBe(0)

    // Mirror case: stored timezone, dropped session, then failed setMedia closes the replacement session.
    await emulation.setTimezone(stubSession, stubBrowser, 'tab-2', { timezone: 'UTC' })
    sessionsByPage.get('tab-2')![0].drop()

    failNextMethod = 'Emulation.setEmulatedMedia'
    await expect(
      emulation.setMedia(stubSession, stubBrowser, 'tab-2', { forcedColors: 'active' })
    ).rejects.toThrow('CDP failure on Emulation.setEmulatedMedia')

    const leakedCandidate2 = sessionsByPage.get('tab-2')![1]
    expect(leakedCandidate2.session.isOpen()).toBe(false)
    expect(leakedCandidate2.closeCount()).toBe(1)

    emulation.clear(true)
  })

  it('reapplies disconnected overrides before browserEval and before browserGoto loads the new document', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    const activeSockets = new Set<WebSocket>()
    const timeline: string[] = []
    wss.on('connection', (socket) => {
      activeSockets.add(socket)
      socket.on('close', () => {
        activeSockets.delete(socket)
      })
      socket.on('message', (raw) => {
        const request = CdpRequestSchema.parse(JSON.parse(raw.toString()))
        if (request.method === 'Target.attachToTarget') {
          socket.send(JSON.stringify({ id: request.id, result: { sessionId: 'cdp-session-1' } }))
          return
        }
        if (
          request.method === 'Emulation.setEmulatedMedia' ||
          request.method === 'Emulation.setTimezoneOverride'
        ) {
          timeline.push(`cdp:${request.method}`)
        }
        socket.send(JSON.stringify({ id: request.id, result: {} }))
      })
    })
    await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
    const address = wss.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP listening address')
    }
    const addr: AddressInfo = address
    const cdpUrl = `ws://127.0.0.1:${addr.port}`

    vi.spyOn(ExternalChromiumBrowserSession.prototype, 'start').mockResolvedValue('t1')
    vi.spyOn(ExternalChromiumBrowserSession.prototype, 'stop').mockResolvedValue(undefined)
    vi.spyOn(ExternalChromiumBrowserSession.prototype, 'readTabs').mockResolvedValue([
      {
        active: true,
        tabId: 't1',
        targetId: 'target-1',
        title: 'Test',
        url: 'https://example.test'
      }
    ])
    vi.spyOn(ExternalChromiumBrowserSession.prototype, 'run').mockImplementation(async (args) => {
      if (args[0] === 'get' && args[1] === 'cdp-url') {
        return { cdpUrl }
      }
      if (args[0] === 'eval') {
        timeline.push('session:eval')
        return { result: 'ok' }
      }
      if (args[0] === 'open') {
        timeline.push('session:open')
        return { url: args[1] }
      }
      return {}
    })

    const dropAllSockets = async (): Promise<void> => {
      expect(activeSockets.size).toBeGreaterThan(0)
      for (const socket of activeSockets) {
        // Close handshake completes only after the client socket leaves OPEN and replies.
        socket.close()
      }
      await vi.waitFor(() => expect(activeSockets.size).toBe(0))
    }

    const browserProcess = new ExternalChromiumBrowserProcess(
      '/bin/false',
      { executablePath: '/bin/false', provider: 'chromium' },
      '/tmp/orca-test-emulation-state'
    )
    try {
      await browserProcess.start()
      const commands = browserProcess.createCommands(makeCommandHost())
      await commands.browserTabCreate({ url: 'https://example.test' })
      await commands.browserSetMedia({ forcedColors: 'active' })
      await commands.browserSetTimezone({ timezone: 'America/Los_Angeles' })

      // Drop the persistent CDP socket, then run browserEval -> overrides must reapply BEFORE eval.
      await dropAllSockets()
      timeline.length = 0
      await commands.browserEval({ expression: 'Intl.DateTimeFormat().resolvedOptions().timeZone' })
      expect(timeline).toEqual([
        'cdp:Emulation.setEmulatedMedia',
        'cdp:Emulation.setTimezoneOverride',
        'session:eval'
      ])

      // Drop the persistent CDP socket again, then navigate -> overrides must reapply BEFORE open.
      await dropAllSockets()
      timeline.length = 0
      await commands.browserGoto({ url: 'https://example.test/next' })
      expect(timeline).toEqual([
        'cdp:Emulation.setEmulatedMedia',
        'cdp:Emulation.setTimezoneOverride',
        'session:open'
      ])
    } finally {
      await browserProcess.stop()
      for (const socket of activeSockets) {
        socket.terminate()
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()))
    }
  })
})
