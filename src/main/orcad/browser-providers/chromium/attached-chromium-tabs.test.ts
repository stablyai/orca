import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { AttachedChromiumTabs } from './attached-chromium-tabs'
import {
  normalizeAttachedChromiumTabKeys,
  parseAgentBrowserTabs
} from './external-chromium-agent-browser-protocol'
import { withExternalChromiumBrowserCdp } from './external-chromium-page-cdp'

const connectToBrowser = vi.hoisted(() => vi.fn<typeof withExternalChromiumBrowserCdp>())

vi.mock(import('./external-chromium-page-cdp'), async (importOriginal) => {
  const actual = await importOriginal()
  connectToBrowser.mockImplementation(actual.withExternalChromiumBrowserCdp)
  return {
    ...actual,
    withExternalChromiumBrowserCdp: vi.fn()
  }
})

const endpoint = 'ws://127.0.0.1:9222/devtools/browser/example'
const target = '6421AA6088F3B7019EED5291F6A02137'
const ownerTarget = 'E03C2415711BC8ADF02C4B3791F8A1DB'
const blankTarget = 'F6A3B935ADB9374187416AECA15C499A'
const ownerPage = {
  tabId: 't1',
  targetId: ownerTarget,
  active: false,
  title: '',
  url: 'about:blank'
}
const orcaPage = { ...ownerPage, targetId: target, tabId: 't2', active: true }

function mockBrowser(targetIds: readonly string[]) {
  const pages = new Set(targetIds)
  const send = vi.fn(async (method: string, params?: Record<string, unknown>) => {
    if (method === 'Target.getTargets') {
      return { targetInfos: [...pages].map((targetId) => ({ targetId, type: 'page' })) }
    }
    if (method === 'Target.createTarget') {
      pages.add(blankTarget)
      return { targetId: blankTarget }
    }
    if (method === 'Target.closeTarget' && typeof params?.targetId === 'string') {
      return { success: pages.delete(params.targetId) }
    }
    throw new Error(`Unexpected browser command ${method}`)
  })
  vi.mocked(withExternalChromiumBrowserCdp).mockImplementation((_, callback) => callback(send))
  return { send, pages }
}

function mockDriver(tabs = [orcaPage]) {
  return vi.fn(async (command: readonly string[]) =>
    command[0] === 'get' ? { cdpUrl: endpoint } : { tabs }
  )
}

describe('AttachedChromiumTabs', () => {
  it('uses the same key after the driver renumbers an attached tab', async () => {
    const first = normalizeAttachedChromiumTabKeys(['tab'], { tabs: [orcaPage] })
    const after = normalizeAttachedChromiumTabKeys(['tab'], {
      tabs: [
        { ...ownerPage, tabId: 't2' },
        { ...orcaPage, tabId: 't1' }
      ]
    })
    expect(parseAgentBrowserTabs(first)[0].tabId).toBe(target)
    expect(parseAgentBrowserTabs(after).map((tab) => tab.tabId)).toEqual([ownerTarget, target])

    const { send, pages } = mockBrowser([ownerTarget, target])
    const tabs = new AttachedChromiumTabs({ run: mockDriver() }, endpoint)
    expect(await tabs.start()).toBe(target)
    await tabs.closeAll(100)
    expect(send).toHaveBeenCalledWith('Target.closeTarget', { targetId: target })
    expect([...pages]).toEqual([ownerTarget])
  })

  it('passes the start signal and recovers only the pinned target after interruption', async () => {
    const controller = new AbortController()
    const { pages } = mockBrowser([ownerTarget, target])
    const run = mockDriver([ownerPage, orcaPage]).mockRejectedValueOnce(new Error('aborted'))
    const tabs = new AttachedChromiumTabs({ run }, endpoint)
    await expect(tabs.start(controller.signal)).rejects.toThrow('aborted')
    expect(run).toHaveBeenNthCalledWith(1, ['tab'], { signal: controller.signal })
    await tabs.closeAll(100)
    expect([...pages]).toEqual([ownerTarget])
  })

  it('creates a blank tab before closing the last owned target', async () => {
    const { send, pages } = mockBrowser([target])
    const tabs = new AttachedChromiumTabs({ run: mockDriver() }, endpoint)
    await tabs.start()
    await tabs.closeAll(100)
    expect(send.mock.calls).toEqual([
      ['Target.getTargets'],
      ['Target.createTarget', { url: 'about:blank' }],
      ['Target.closeTarget', { targetId: target }],
      ['Target.getTargets']
    ])
    expect([...pages]).toEqual([blankTarget])
  })

  it('waits for an acknowledged close to remove the target', async () => {
    const { send, pages } = mockBrowser([target, ownerTarget])
    const normalSend = send.getMockImplementation()!
    let closeRequested = false
    let closingReads = 0
    send.mockImplementation(async (method, params) => {
      if (method === 'Target.closeTarget') {
        closeRequested = true
        return { success: true }
      }
      if (method === 'Target.getTargets' && closeRequested && ++closingReads === 2) {
        pages.delete(target)
      }
      return normalSend(method, params)
    })
    const tabs = new AttachedChromiumTabs({ run: mockDriver() }, endpoint)
    await tabs.start()
    await tabs.closeAll(1000)
    expect([...pages]).toEqual([ownerTarget])
  })

  it('uses the recorded endpoint if the driver crashes before cleanup', async () => {
    const { pages } = mockBrowser([target, ownerTarget])
    const run = mockDriver()
    const tabs = new AttachedChromiumTabs({ run }, endpoint)
    await tabs.start()
    run.mockRejectedValue(new Error('Browser not launched'))
    await tabs.closeAll(1000)
    expect([...pages]).toEqual([ownerTarget])
    expect(vi.mocked(withExternalChromiumBrowserCdp).mock.lastCall?.[0]).toBe(endpoint)
  })

  it.each([
    'WebSocket',
    'HTTP version discovery',
    'HTTP target discovery',
    'HTTP socket fallback'
  ] as const)(
    'uses configured %s to close a registered target when the driver cannot report its endpoint',
    async (connection) => {
      const { pages, send } = mockBrowser([target, ownerTarget])
      vi.mocked(withExternalChromiumBrowserCdp).mockImplementationOnce(connectToBrowser)
      const discoveredSocketUrl =
        'ws://chrome.internal:9222/devtools/browser/fixture?profile=fixture'
      const discoveryRequests: string[] = []
      const socketRequests: string[] = []
      const server = createServer((request, response) => {
        discoveryRequests.push(request.url ?? '')
        if (connection === 'HTTP version discovery' && request.url === '/json/version') {
          response
            .writeHead(200, { 'Content-Type': 'application/json' })
            .end(JSON.stringify({ webSocketDebuggerUrl: discoveredSocketUrl }))
          return
        }
        if (connection === 'HTTP target discovery' && request.url === '/json/list') {
          response.writeHead(200, { 'Content-Type': 'application/json' }).end(
            JSON.stringify([
              { type: 'page', webSocketDebuggerUrl: 'ws://chrome.internal/devtools/page/fixture' },
              { type: 'browser', webSocketDebuggerUrl: discoveredSocketUrl }
            ])
          )
          return
        }
        response.writeHead(404).end()
      })
      const sockets = new WebSocketServer({ server })
      sockets.on('connection', (socket, request) => {
        socketRequests.push(request.url ?? '')
        socket.on('message', (data) => {
          const { id, method, params } = JSON.parse(data.toString())
          void send(method, params).then((result) => socket.send(JSON.stringify({ id, result })))
        })
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      if (!address || typeof address === 'string') {
        throw new Error('Expected a listening TCP address')
      }
      const host = `127.0.0.1:${address.port}`
      const socketPath =
        connection === 'HTTP socket fallback'
          ? '/devtools/browser?key=example'
          : '/devtools/browser/fixture?profile=fixture&key=example'
      const configuredEndpoint =
        connection === 'WebSocket' ? `ws://${host}${socketPath}` : `http://${host}?key=example`
      try {
        const run = vi.fn(async (command: readonly string[]) => {
          if (command[0] === 'get') {
            throw new Error('Browser driver disconnected')
          }
          return { tabs: [ownerPage, orcaPage] }
        })
        const tabs = new AttachedChromiumTabs({ run }, configuredEndpoint)
        await expect(tabs.start()).rejects.toThrow('Browser driver disconnected')
        await tabs.closeAll(1000)
        expect([...pages]).toEqual([ownerTarget])
        expect(discoveryRequests).toEqual(
          {
            WebSocket: [],
            'HTTP version discovery': ['/json/version'],
            'HTTP target discovery': ['/json/version', '/json/list'],
            'HTTP socket fallback': ['/json/version', '/json/list']
          }[connection]
        )
        expect(socketRequests).toEqual([socketPath])
        expect(run).toHaveBeenCalledTimes(2)
      } finally {
        for (const socket of sockets.clients) {
          socket.terminate()
        }
        sockets.close()
        await new Promise<void>((resolve) => server.close(() => resolve()))
      }
    }
  )

  it('closes only the labeled target if driver setup fails after registration', async () => {
    const { pages } = mockBrowser([target, ownerTarget])
    const run = mockDriver()
    const read = run.getMockImplementation()!
    const tabs = new AttachedChromiumTabs({ run }, endpoint)
    await tabs.start()
    let label: string | undefined
    run.mockImplementation(async (command) => {
      if (command[0] === 'tab' && command[1] === 'new') {
        label = command[3]
        pages.add(blankTarget)
        throw new Error('Cannot navigate new tab')
      }
      if (command[0] === 'tab' && !command[1]) {
        return { tabs: [ownerPage, orcaPage, { ...orcaPage, targetId: blankTarget, label }] }
      }
      return read(command)
    })
    await expect(tabs.create('https://example.test')).rejects.toThrow('Cannot navigate new tab')
    expect([...pages]).toEqual([target, ownerTarget])
  })

  it('recovers a labeled tab when both immediate recovery and the first shutdown lookup fail', async () => {
    const { pages } = mockBrowser([target, ownerTarget])
    const run = mockDriver()
    const read = run.getMockImplementation()!
    const tabs = new AttachedChromiumTabs({ run }, endpoint)
    await tabs.start()
    let label: string | undefined
    let failedLookupsRemaining = 2
    run.mockImplementation(async (command) => {
      if (command[0] === 'tab' && command[1] === 'new') {
        label = command[3]
        pages.add(blankTarget)
        throw new Error('Cannot navigate new tab')
      }
      if (command[0] === 'tab' && !command[1]) {
        if (failedLookupsRemaining > 0) {
          failedLookupsRemaining--
          throw new Error('Cannot list tabs yet')
        }
        return { tabs: [ownerPage, orcaPage, { ...orcaPage, targetId: blankTarget, label }] }
      }
      return read(command)
    })
    await expect(tabs.create('https://example.test')).rejects.toThrow('Cannot navigate new tab')
    await tabs.closeAll(1000)
    expect([...pages]).toEqual([ownerTarget])
  })

  it('opens both connections before completing the first of two serialized closes', async () => {
    const { send, pages } = mockBrowser([target, ownerTarget])
    const connect = vi.mocked(withExternalChromiumBrowserCdp)
    const initialConnectionCount = connect.mock.calls.length
    const normalSend = send.getMockImplementation()!
    const closingFirstTab = Promise.withResolvers<void>()
    const releaseFirstTab = Promise.withResolvers<void>()
    send.mockImplementation(async (method, params) => {
      if (method === 'Target.closeTarget' && params?.targetId === target) {
        closingFirstTab.resolve()
        await releaseFirstTab.promise
      }
      return normalSend(method, params)
    })
    const first = new AttachedChromiumTabs({ run: mockDriver() }, endpoint)
    const second = new AttachedChromiumTabs(
      { run: mockDriver([{ ...ownerPage, active: true }]) },
      endpoint
    )
    await Promise.all([first.start(), second.start()])

    const firstClose = first.closeAll(1000)
    await closingFirstTab.promise
    const secondClose = second.closeAll(1000)
    try {
      await vi.waitFor(() => expect(connect.mock.calls.length).toBe(initialConnectionCount + 2), {
        timeout: 300
      })
      expect(send).not.toHaveBeenCalledWith('Target.closeTarget', { targetId: ownerTarget })
      expect(send).not.toHaveBeenCalledWith('Target.createTarget', { url: 'about:blank' })
    } finally {
      releaseFirstTab.resolve()
      await Promise.all([firstClose, secondClose])
    }
    expect([...pages]).toEqual([blankTarget])
  })

  it('does not close a target after its queued cleanup times out', async () => {
    const { send, pages } = mockBrowser([target, ownerTarget])
    const normalSend = send.getMockImplementation()!
    const firstStarted = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    send.mockImplementation(async (method, params) => {
      if (method === 'Target.closeTarget' && params?.targetId === target) {
        firstStarted.resolve()
        await releaseFirst.promise
      }
      return normalSend(method, params)
    })
    const first = new AttachedChromiumTabs({ run: mockDriver() }, endpoint)
    const second = new AttachedChromiumTabs(
      { run: mockDriver([{ ...ownerPage, active: true }]) },
      endpoint
    )
    await Promise.all([first.start(), second.start()])
    const firstClose = first.closeAll(1000)
    await firstStarted.promise
    const secondClose = second.closeAll(25).catch((error: unknown) => error)
    const guard = new AbortController()
    try {
      await expect(
        Promise.race([secondClose, delay(250, 'still queued', { signal: guard.signal })])
      ).resolves.toMatchObject({ code: 'browser_timeout' })
    } finally {
      guard.abort()
      releaseFirst.resolve()
      await Promise.all([firstClose, secondClose])
    }
    expect([...pages]).toEqual([ownerTarget])

    await second.closeAll(1000)
    expect([...pages]).toEqual([blankTarget])
  })

  it('keeps ownership when Chrome reports a close while still listing the target', async () => {
    const { send, pages } = mockBrowser([target, ownerTarget])
    const normalSend = send.getMockImplementation()!
    send.mockImplementation(async (method, params) =>
      method === 'Target.closeTarget' ? { success: true } : normalSend(method, params)
    )
    const tabs = new AttachedChromiumTabs({ run: mockDriver() }, endpoint)
    await tabs.start()
    await expect(tabs.closeAll(100)).rejects.toMatchObject({ code: 'browser_timeout' })
    send.mockImplementation(normalSend)
    await tabs.closeAll(100)
    expect([...pages]).toEqual([ownerTarget])
  })
})
