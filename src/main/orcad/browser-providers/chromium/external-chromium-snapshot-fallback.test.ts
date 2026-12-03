import { createServer, type AddressInfo, type Socket } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'
import { z } from 'zod'
import type { AgentBrowserStep, AgentBrowserTab } from './external-chromium-browser-session'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import { captureExternalChromiumSnapshot } from './external-chromium-snapshot-fallback'
import {
  externalChromiumTabInfo,
  type ExternalChromiumPageRecord
} from './external-chromium-tab-projection'

const PAGE: ExternalChromiumPageRecord = {
  agentPageId: 't1',
  publicPageId: 'page-public-1',
  worktreeId: 'wt-1'
}

const OLD_TAB: AgentBrowserTab = {
  active: true,
  tabId: 't1',
  targetId: 'target-1',
  title: 'Old Page',
  url: 'https://example.test/old'
}

const SNAPSHOT_RESULT = {
  snapshot: '- main\n  - button "Continue" [ref=e1]',
  refs: { e1: { role: 'button', name: 'Continue' } }
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop()
    await cleanup?.()
  }
})

const CdpRequestSchema = z.object({
  id: z.number(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional()
})

function listeningPort(server: { address(): string | AddressInfo | null }): number {
  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    throw new Error('Expected TCP listening address')
  }
  return addr.port
}

async function startStalledTcpServer(): Promise<{
  cdpUrl: string
  accepted: Promise<void>
  closed: Promise<void>
}> {
  const sockets = new Set<Socket>()
  let resolveAccepted!: () => void
  let resolveClosed!: () => void
  const accepted = new Promise<void>((resolve) => {
    resolveAccepted = resolve
  })
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve
  })
  const server = createServer((socket) => {
    sockets.add(socket)
    // Drain incoming HTTP upgrade bytes so Node emits `close` as soon as the client terminates.
    socket.resume()
    resolveAccepted()
    socket.once('close', () => {
      sockets.delete(socket)
      resolveClosed()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    for (const socket of sockets) {
      socket.destroy()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const port = listeningPort(server)
  return { cdpUrl: `ws://127.0.0.1:${port}/devtools/browser/stalled`, accepted, closed }
}

async function startMockCdpServer(
  onCommand: (
    method: string,
    params: Record<string, unknown>
  ) => { result?: unknown; error?: { message: string } }
): Promise<string> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => server.once('listening', resolve))
  server.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const msg = CdpRequestSchema.parse(JSON.parse(raw.toString()))
      const reply = onCommand(msg.method, msg.params ?? {})
      socket.send(JSON.stringify({ id: msg.id, ...reply }))
    })
  })
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        for (const client of server.clients) {
          client.terminate()
        }
        server.close(() => resolve())
      })
  )
  const port = listeningPort(server)
  return `ws://127.0.0.1:${port}`
}

function makeFakeSession(options: {
  tab: AgentBrowserTab
  cdpUrl?: string
  events: string[]
  onReadTabs?: () => AgentBrowserTab[]
}) {
  return {
    runSteps: async (
      commands: readonly (readonly string[])[],
      stepOptions?: { bail?: boolean }
    ): Promise<AgentBrowserStep[]> => {
      options.events.push(
        `runSteps:${commands.map((cmd) => cmd[0]).join(',')}:bail=${String(Boolean(stepOptions?.bail))}`
      )
      return [
        { success: true, result: SNAPSHOT_RESULT },
        { success: true, result: { tabs: [options.tab] } }
      ]
    },
    run: async (command: readonly string[]): Promise<unknown> => {
      options.events.push(`run:${command.join(' ')}`)
      if (command[0] === 'get' && command[1] === 'cdp-url') {
        return { cdpUrl: options.cdpUrl ?? '' }
      }
      throw new Error(`Unexpected session.run command: ${command.join(' ')}`)
    },
    readTabs: async (): Promise<AgentBrowserTab[]> => {
      options.events.push('readTabs')
      return options.onReadTabs ? options.onReadTabs() : [options.tab]
    }
  }
}

describe('captureExternalChromiumSnapshot', () => {
  it('captures AX snapshot + tab metadata before CDP fallback and returns AX metadata when CDP stalls', async () => {
    const events: string[] = []
    const stalled = await startStalledTcpServer()
    const session = makeFakeSession({ tab: OLD_TAB, cdpUrl: stalled.cdpUrl, events })

    const startedAt = Date.now()
    const result = await captureExternalChromiumSnapshot({
      session,
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })
    const elapsedMs = Date.now() - startedAt
    await stalled.accepted
    await stalled.closed

    expect(events).toEqual(['runSteps:snapshot,tab:bail=true', 'run:get cdp-url'])
    expect(elapsedMs).toBeLessThan(5_000)
    expect(result).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: SNAPSHOT_RESULT.snapshot,
      refs: [{ ref: 'e1', role: 'button', name: 'Continue' }],
      url: OLD_TAB.url,
      title: OLD_TAB.title
    })
  })

  it('discards DOM fallback probe and preserves the snapshotted document URL/title when navigation occurs during fallback', async () => {
    const events: string[] = []
    const cdpMethods: string[] = []
    let frameTreeReads = 0
    let currentTab: AgentBrowserTab = OLD_TAB

    const cdpUrl = await startMockCdpServer((method) => {
      cdpMethods.push(method)
      if (method === 'Target.attachToTarget') {
        return { result: { sessionId: 'cdp-session-1' } }
      }
      if (method === 'Page.getFrameTree') {
        frameTreeReads += 1
        if (frameTreeReads === 1) {
          return {
            result: {
              frameTree: {
                frame: { id: 'frame-1', loaderId: 'loader-old', url: OLD_TAB.url }
              }
            }
          }
        }
        return {
          result: {
            frameTree: {
              frame: {
                id: 'frame-1',
                loaderId: 'loader-new',
                url: 'https://example.test/new'
              }
            }
          }
        }
      }
      if (method === 'Page.createIsolatedWorld') {
        return { result: { executionContextId: 42 } }
      }
      if (method === 'Runtime.evaluate') {
        // Simulate page navigation while fallback script evaluates.
        currentTab = {
          ...OLD_TAB,
          title: 'New Page',
          url: 'https://example.test/new'
        }
        return {
          result: {
            result: {
              value: {
                items: [{ label: 'New Nav Item', selector: '#new-nav > a', kind: 'anchor' }],
                overflowCount: 0
              }
            }
          }
        }
      }
      return { error: { message: `Unexpected CDP method: ${method}` } }
    })

    const session = makeFakeSession({
      tab: OLD_TAB,
      cdpUrl,
      events,
      onReadTabs: () => [currentTab]
    })

    const result = await captureExternalChromiumSnapshot({
      session,
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })

    expect(events).toEqual(['runSteps:snapshot,tab:bail=true', 'run:get cdp-url'])
    expect(cdpMethods).toEqual([
      'Target.attachToTarget',
      'Page.getFrameTree',
      'Page.createIsolatedWorld',
      'Runtime.evaluate',
      'Page.getFrameTree'
    ])
    expect(result).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: SNAPSHOT_RESULT.snapshot,
      refs: [{ ref: 'e1', role: 'button', name: 'Continue' }],
      url: OLD_TAB.url,
      title: OLD_TAB.title
    })
  })

  it('skips isolated world evaluation when main frame URL already changed before Page.getFrameTree, and skips CDP when beforeUrl mismatches', async () => {
    const cdpMethods: string[] = []
    const cdpUrl = await startMockCdpServer((method) => {
      cdpMethods.push(method)
      if (method === 'Target.attachToTarget') {
        return { result: { sessionId: 'cdp-session-2' } }
      }
      if (method === 'Page.getFrameTree') {
        return {
          result: {
            frameTree: {
              frame: { id: 'frame-1', loaderId: 'loader-new', url: 'https://example.test/other' }
            }
          }
        }
      }
      return { error: { message: `Unexpected CDP method: ${method}` } }
    })

    const mismatchEvents: string[] = []
    const mismatchResult = await captureExternalChromiumSnapshot({
      session: makeFakeSession({ tab: OLD_TAB, cdpUrl, events: mismatchEvents }),
      page: PAGE,
      params: {},
      beforeUrl: 'https://example.test/earlier',
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })
    expect(mismatchEvents).toEqual(['runSteps:snapshot,tab:bail=true'])
    expect(cdpMethods).toEqual([])
    expect(mismatchResult).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: SNAPSHOT_RESULT.snapshot,
      refs: [{ ref: 'e1', role: 'button', name: 'Continue' }],
      url: OLD_TAB.url,
      title: OLD_TAB.title
    })

    const movedEvents: string[] = []
    const movedResult = await captureExternalChromiumSnapshot({
      session: makeFakeSession({ tab: OLD_TAB, cdpUrl, events: movedEvents }),
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })
    expect(movedEvents).toEqual(['runSteps:snapshot,tab:bail=true', 'run:get cdp-url'])
    expect(cdpMethods).toEqual(['Target.attachToTarget', 'Page.getFrameTree'])
    expect(movedResult).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: SNAPSHOT_RESULT.snapshot,
      refs: [{ ref: 'e1', role: 'button', name: 'Continue' }],
      url: OLD_TAB.url,
      title: OLD_TAB.title
    })
  })

  it('enforces a single aggregate deadline across get cdp-url, attach, and CDP calls while skipping readTabs when tab is provided', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await new Promise<void>((resolve) => server.once('listening', resolve))
    let serverClosed!: () => void
    const closed = new Promise<void>((resolve) => {
      serverClosed = resolve
    })
    server.on('connection', (socket) => {
      socket.once('close', () => serverClosed())
      socket.on('message', (raw) => {
        const msg = CdpRequestSchema.parse(JSON.parse(raw.toString()))
        if (msg.method === 'Target.attachToTarget') {
          socket.send(JSON.stringify({ id: msg.id, result: { sessionId: 'cdp-session-3' } }))
        }
        // Intentionally stall Page.getFrameTree without replying.
      })
    })
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) {
            client.terminate()
          }
          server.close(() => resolve())
        })
    )
    const port = listeningPort(server)
    const events: string[] = []
    const session = {
      runSteps: async () => [],
      run: async (command: readonly string[]) => {
        events.push(`run:${command.join(' ')}`)
        await new Promise((resolve) => setTimeout(resolve, 80))
        return { cdpUrl: `ws://127.0.0.1:${port}` }
      },
      readTabs: async () => {
        events.push('readTabs')
        return [OLD_TAB]
      }
    }

    const startedAt = Date.now()
    await expect(
      withExternalChromiumPageCdp(
        session,
        session,
        PAGE.agentPageId,
        async (send) => send('Page.getFrameTree'),
        { tab: OLD_TAB, timeoutMs: 200 }
      )
    ).rejects.toThrow('timed out')
    const elapsedMs = Date.now() - startedAt
    await closed

    expect(events).toEqual(['run:get cdp-url'])
    expect(elapsedMs).toBeLessThan(1_000)
  })

  it('appends DOM fallback items when main frame identity matches before and after evaluation', async () => {
    const cdpUrl = await startMockCdpServer((method) => {
      if (method === 'Target.attachToTarget') {
        return { result: { sessionId: 'cdp-session-4' } }
      }
      if (method === 'Page.getFrameTree') {
        return {
          result: {
            frameTree: {
              frame: { id: 'frame-1', loaderId: 'loader-old', url: OLD_TAB.url }
            }
          }
        }
      }
      if (method === 'Page.createIsolatedWorld') {
        return { result: { executionContextId: 9 } }
      }
      if (method === 'Runtime.evaluate') {
        return {
          result: {
            result: {
              value: {
                items: [{ label: 'Settings', selector: '#sidebar-settings', kind: 'anchor' }],
                overflowCount: 0
              }
            }
          }
        }
      }
      return { error: { message: `Unexpected CDP method: ${method}` } }
    })

    const events: string[] = []
    const result = await captureExternalChromiumSnapshot({
      session: makeFakeSession({ tab: OLD_TAB, cdpUrl, events }),
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })

    expect(events).toEqual(['runSteps:snapshot,tab:bail=true', 'run:get cdp-url'])
    expect(result).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: [
        SNAPSHOT_RESULT.snapshot,
        '',
        'Additional clickable DOM items (no accessibility ref; use --selector):',
        '- "Settings" [selector="#sidebar-settings"]'
      ].join('\n'),
      refs: [{ ref: 'e1', role: 'button', name: 'Continue' }],
      url: OLD_TAB.url,
      title: OLD_TAB.title
    })
  })
})
