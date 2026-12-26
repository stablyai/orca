import type { AddressInfo } from 'node:net'
import { runInNewContext } from 'node:vm'
import { Window } from 'happy-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { z } from 'zod'
import type { AgentBrowserStep, AgentBrowserTab } from './external-chromium-browser-session'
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
})
