import { createServer, type AddressInfo, type Socket } from 'node:net'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { z } from 'zod'
import type { AgentBrowserStep, AgentBrowserTab } from './external-chromium-browser-session'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import { captureExternalChromiumSnapshot } from './external-chromium-snapshot-fallback'
import {
  externalChromiumTabInfo,
  type ExternalChromiumPageRecord
} from './external-chromium-tab-projection'

const FIXED_NOW_MS = 1_796_339_030_000
const OLD_DOC_TIME_ORIGIN = FIXED_NOW_MS - 1_500
const RELOADED_DOC_TIME_ORIGIN = FIXED_NOW_MS + 50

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

const NEW_TAB: AgentBrowserTab = {
  active: true,
  tabId: 't1',
  targetId: 'target-1',
  title: 'New Page',
  url: 'https://example.test/new'
}

const SNAPSHOT_RESULT = {
  snapshot: '- main\n  - button "Continue" [ref=e1]',
  refs: { e1: { role: 'button', name: 'Continue' } }
}

const NEW_SNAPSHOT_RESULT = {
  snapshot: '- main\n  - button "Confirm" [ref=e2]',
  refs: { e2: { role: 'button', name: 'Confirm' } }
}

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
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

function evaluateBoundProbeInDom(
  expression: string,
  options: { url: string; timeOrigin: number; html?: string }
): unknown {
  const win = new Window({ url: options.url })
  cleanups.push(async () => {
    await win.happyDOM.close()
  })
  win.document.body.innerHTML =
    options.html ?? '<nav><a id="sidebar-settings" style="cursor:pointer">Settings</a></nav>'
  for (const el of win.document.querySelectorAll('a')) {
    el.getBoundingClientRect = () => new win.DOMRect(0, 0, 80, 24)
  }
  return runInNewContext(expression, {
    window: win,
    document: win.document,
    NodeFilter: win.NodeFilter,
    performance: { timeOrigin: options.timeOrigin },
    location: { href: options.url }
  })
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
  onRunSteps?: (attempt: number) => AgentBrowserStep[]
}) {
  let attempts = 0
  return {
    runSteps: async (
      commands: readonly (readonly string[])[],
      stepOptions?: { bail?: boolean }
    ): Promise<AgentBrowserStep[]> => {
      options.events.push(
        `runSteps:${commands.map((cmd) => cmd[0]).join(',')}:bail=${String(Boolean(stepOptions?.bail))}`
      )
      const attempt = attempts
      attempts += 1
      if (options.onRunSteps) {
        return options.onRunSteps(attempt)
      }
      return [
        { success: true, result: { tabs: [options.tab] } },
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
  it('captures AX snapshot + tab metadata before CDP fallback without renderer eval and returns AX metadata when CDP stalls', async () => {
    const events: string[] = []
    const stalled = await startStalledTcpServer()
    const session = makeFakeSession({ tab: OLD_TAB, cdpUrl: stalled.cdpUrl, events })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW_MS })
    const capturePromise = captureExternalChromiumSnapshot({
      session,
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })
    await stalled.accepted
    await vi.advanceTimersByTimeAsync(2_000)
    const result = await capturePromise
    await stalled.closed

    expect(events).toEqual(['runSteps:tab,snapshot,tab:bail=true', 'run:get cdp-url'])
    expect(result).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: SNAPSHOT_RESULT.snapshot,
      refs: [{ ref: 'e1', role: 'button', name: 'Continue' }],
      url: OLD_TAB.url,
      title: OLD_TAB.title
    })
  })

  it('discards DOM fallback probe and preserves the snapshotted document URL/title when navigation occurs during fallback', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW_MS })
    const events: string[] = []
    const cdpMethods: string[] = []
    let frameTreeReads = 0
    let currentTab: AgentBrowserTab = OLD_TAB

    const cdpUrl = await startMockCdpServer((method, params) => {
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
                url: NEW_TAB.url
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
        currentTab = NEW_TAB
        const value = evaluateBoundProbeInDom(String(params.expression), {
          url: OLD_TAB.url,
          timeOrigin: OLD_DOC_TIME_ORIGIN
        })
        return { result: { result: { value } } }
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

    expect(events).toEqual(['runSteps:tab,snapshot,tab:bail=true', 'run:get cdp-url'])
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

  it('rejects DOM fallback on same-URL reload between AX capture and post-AX CDP even when both frame-tree reads see the reloaded document', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW_MS })
    const events: string[] = []
    const cdpMethods: string[] = []

    const cdpUrl = await startMockCdpServer((method, params) => {
      cdpMethods.push(method)
      if (method === 'Target.attachToTarget') {
        return { result: { sessionId: 'cdp-session-reload' } }
      }
      if (method === 'Page.getFrameTree') {
        // Both pre- and post-eval reads observe the new document loaded at the exact same URL.
        return {
          result: {
            frameTree: {
              frame: { id: 'frame-1', loaderId: 'loader-reloaded', url: OLD_TAB.url }
            }
          }
        }
      }
      if (method === 'Page.createIsolatedWorld') {
        return { result: { executionContextId: 77 } }
      }
      if (method === 'Runtime.evaluate') {
        // Execute the real emitted expression against the reloaded document's performance.timeOrigin >= axStartedAt.
        const value = evaluateBoundProbeInDom(String(params.expression), {
          url: OLD_TAB.url,
          timeOrigin: RELOADED_DOC_TIME_ORIGIN
        })
        return { result: { result: { value } } }
      }
      return { error: { message: `Unexpected CDP method: ${method}` } }
    })

    const result = await captureExternalChromiumSnapshot({
      session: makeFakeSession({ tab: OLD_TAB, cdpUrl, events }),
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })

    expect(events).toEqual(['runSteps:tab,snapshot,tab:bail=true', 'run:get cdp-url'])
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

  it('retries once on mid-batch navigation and fails instead of returning mixed AX refs and URL/title if navigation persists', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW_MS })
    const cdpUrl = await startMockCdpServer((method, params) => {
      if (method === 'Target.attachToTarget') {
        return { result: { sessionId: 'cdp-session-retry' } }
      }
      if (method === 'Page.getFrameTree') {
        return {
          result: {
            frameTree: {
              frame: { id: 'frame-1', loaderId: 'loader-settled', url: NEW_TAB.url }
            }
          }
        }
      }
      if (method === 'Page.createIsolatedWorld') {
        return { result: { executionContextId: 11 } }
      }
      if (method === 'Runtime.evaluate') {
        const value = evaluateBoundProbeInDom(String(params.expression), {
          url: NEW_TAB.url,
          timeOrigin: OLD_DOC_TIME_ORIGIN
        })
        return { result: { result: { value } } }
      }
      return { error: { message: `Unexpected CDP method: ${method}` } }
    })

    const settledEvents: string[] = []
    const settledResult = await captureExternalChromiumSnapshot({
      session: makeFakeSession({
        tab: NEW_TAB,
        cdpUrl,
        events: settledEvents,
        onRunSteps: (attempt) =>
          attempt === 0
            ? [
                { success: true, result: { tabs: [OLD_TAB] } },
                { success: true, result: SNAPSHOT_RESULT },
                { success: true, result: { tabs: [NEW_TAB] } }
              ]
            : [
                { success: true, result: { tabs: [NEW_TAB] } },
                { success: true, result: NEW_SNAPSHOT_RESULT },
                { success: true, result: { tabs: [NEW_TAB] } }
              ]
      }),
      page: PAGE,
      params: {},
      beforeUrl: OLD_TAB.url,
      skipDomFallback: false,
      describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
    })

    expect(settledEvents).toEqual([
      'runSteps:tab,snapshot,tab:bail=true',
      'runSteps:tab,snapshot,tab:bail=true',
      'run:get cdp-url'
    ])
    expect(settledResult).toEqual({
      browserPageId: PAGE.publicPageId,
      snapshot: [
        NEW_SNAPSHOT_RESULT.snapshot,
        '',
        'Additional clickable DOM items (no accessibility ref; use --selector):',
        '- "Settings" [selector="#sidebar-settings"]'
      ].join('\n'),
      refs: [{ ref: 'e2', role: 'button', name: 'Confirm' }],
      url: NEW_TAB.url,
      title: NEW_TAB.title
    })

    const unstableEvents: string[] = []
    await expect(
      captureExternalChromiumSnapshot({
        session: makeFakeSession({
          tab: OLD_TAB,
          cdpUrl,
          events: unstableEvents,
          onRunSteps: () => [
            { success: true, result: { tabs: [OLD_TAB] } },
            { success: true, result: SNAPSHOT_RESULT },
            { success: true, result: { tabs: [NEW_TAB] } }
          ]
        }),
        page: PAGE,
        params: {},
        beforeUrl: OLD_TAB.url,
        skipDomFallback: false,
        describePageFromTabs: (tabs) => externalChromiumTabInfo(PAGE, tabs[0], 0)
      })
    ).rejects.toThrow('Page navigated while capturing snapshot')
    expect(unstableEvents).toEqual([
      'runSteps:tab,snapshot,tab:bail=true',
      'runSteps:tab,snapshot,tab:bail=true'
    ])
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
    expect(mismatchEvents).toEqual(['runSteps:tab,snapshot,tab:bail=true'])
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
    expect(movedEvents).toEqual(['runSteps:tab,snapshot,tab:bail=true', 'run:get cdp-url'])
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
    let frameTreeReceived!: () => void
    const onFrameTree = new Promise<void>((resolve) => {
      frameTreeReceived = resolve
    })
    server.on('connection', (socket) => {
      socket.once('close', () => serverClosed())
      socket.on('message', (raw) => {
        const msg = CdpRequestSchema.parse(JSON.parse(raw.toString()))
        if (msg.method === 'Target.attachToTarget') {
          socket.send(JSON.stringify({ id: msg.id, result: { sessionId: 'cdp-session-3' } }))
        }
        if (msg.method === 'Page.getFrameTree') {
          // Intentionally stall Page.getFrameTree without replying.
          frameTreeReceived()
        }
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
    let resolveCdpUrl!: (value: { cdpUrl: string }) => void
    const cdpUrlPromise = new Promise<{ cdpUrl: string }>((resolve) => {
      resolveCdpUrl = resolve
    })
    const session = {
      runSteps: async () => [],
      run: async (command: readonly string[]) => {
        events.push(`run:${command.join(' ')}`)
        return cdpUrlPromise
      },
      readTabs: async () => {
        events.push('readTabs')
        return [OLD_TAB]
      }
    }

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW_MS })
    const outcome: { error: Error | null } = { error: null }
    const pending = withExternalChromiumPageCdp(
      session,
      session,
      PAGE.agentPageId,
      async (send) => send('Page.getFrameTree'),
      { tab: OLD_TAB, timeoutMs: 200 }
    ).catch((error: unknown) => {
      outcome.error = error instanceof Error ? error : new Error(String(error))
    })

    // Consume 80ms of the 200ms aggregate deadline during `get cdp-url`.
    await vi.advanceTimersByTimeAsync(80)
    resolveCdpUrl({ cdpUrl: `ws://127.0.0.1:${port}` })
    await onFrameTree

    // Only 120ms remain in the aggregate budget (not a fresh 200ms for Page.getFrameTree).
    await vi.advanceTimersByTimeAsync(119)
    expect(outcome.error).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    await pending
    await closed

    expect(outcome.error?.message).toContain('timed out')
    expect(events).toEqual(['run:get cdp-url'])
  })

  it('appends DOM fallback items when emitted expression observes unchanged document loaded before AX capture', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: FIXED_NOW_MS })
    const cdpUrl = await startMockCdpServer((method, params) => {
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
        // Execute the real emitted expression against an unchanged document (timeOrigin < axStartedAt).
        const value = evaluateBoundProbeInDom(String(params.expression), {
          url: OLD_TAB.url,
          timeOrigin: OLD_DOC_TIME_ORIGIN
        })
        return { result: { result: { value } } }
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

    expect(events).toEqual(['runSteps:tab,snapshot,tab:bail=true', 'run:get cdp-url'])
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
