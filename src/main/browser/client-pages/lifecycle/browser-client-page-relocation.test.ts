import { describe, expect, it, vi } from 'vitest'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { BrowserClientPageRendererRequest } from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { BrowserClientPageCommandExecutor } from '../execution/browser-client-page-command-executor'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import { BrowserClientPageRendererBridgeRegistry } from '../renderer/browser-client-page-renderer-bridge'
import type { BrowserClientPageRendererReplyEvent } from '../renderer/browser-client-page-renderer-reply-admission'
import { wakeBrowserClientPage } from './browser-client-page-memory-registry'
import { selectFreedPageRenderer } from './browser-client-page-relocation'

describe('BrowserClientPageMemorySaver cross-window relocation', () => {
  it('relocates live/reloaded pages across windows, preserves URL/revision/affinity, and avoids close deadlock', async () => {
    const events: string[] = []
    let lastRev: number | undefined
    const listeners = new Set<(e: BrowserClientPageRendererReplyEvent, r: unknown) => void>()
    const bridges = new BrowserClientPageRendererBridgeRegistry({
      timeoutMs: 1_000,
      transport: {
        onReply: (f) => void listeners.add(f),
        offReply: (f) => void listeners.delete(f)
      }
    })
    let guestId = 100
    const attach = (id: number, primary: boolean) => {
      const frame = {}
      let dead = false
      const endpoint = {
        get id() {
          if (dead) {
            throw new Error('Object has been destroyed')
          }
          return id
        },
        mainFrame: frame,
        isDestroyed: () => dead,
        send: (_ch: string, payload: unknown) => {
          const req = BrowserClientPageRendererRequest.parse(payload)
          const base = { requestId: req.requestId, page: req.page }
          events.push(
            `${req.type === 'mountPage' ? 'mount' : 'retire'}:${id}:g${req.page.pageHostGeneration}`
          )
          const reply =
            req.type === 'mountPage'
              ? ((lastRev = req.metadataRevision),
                { ...base, type: 'mounted', webContentsId: ++guestId })
              : { ...base, type: 'retired' }
          queueMicrotask(() =>
            listeners.forEach((f) => f({ sender: endpoint, senderFrame: frame }, reply))
          )
        }
      }
      return {
        bridge: bridges.attachRenderer(endpoint, { primary }),
        destroy: () => ((dead = true), bridges.retireRenderer(endpoint))
      }
    }
    const mainWin = attach(11, true)
    const popoutWin = attach(22, false)
    const base = createHarness()
    let liveUrl: string | undefined
    const executor = new BrowserClientPageCommandExecutor({
      ...base.dependencies,
      selectRenderer: bridges.selectRenderer,
      readGuestUrl: () => liveUrl,
      guestBinding: { ...base.dependencies.guestBinding, bindReplacement: vi.fn() },
      routeSessions: {
        preparePage: vi.fn(async ({ rendererWebContentsId, identity }) => {
          events.push(`prepare:${rendererWebContentsId}`)
          const h = identity.browserProfileId === 'profile-b' ? 'b' : 'a'
          return { partition: `persist:orca-browser-v1-${h.repeat(64)}`, release: vi.fn() }
        })
      }
    })
    const signal = new AbortController().signal
    const baseCmd = createCommand('createPage')
    const meta = (gen: number, revision: number) =>
      executor.recordPublishedPageUrl({
        ...baseCmd,
        pageHostGeneration: gen,
        revision,
        url: 'https://example.com/docs',
        title: 'Docs',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null
      })
    const pick = () =>
      selectFreedPageRenderer(bridges, { rendererWebContentsId: 22 }).rendererWebContentsId
    const run = (seq: number, command: Parameters<typeof executor.handle>[0]['command'], gen = 7) =>
      executor.handle(
        {
          ...baseCmd,
          commandSequence: seq,
          commandId: `c-${seq}`,
          pageHostGeneration: gen,
          command
        },
        signal
      )
    try {
      expect(mainWin.bridge.isCurrent() && popoutWin.bridge.isCurrent()).toBe(true)
      expect(await executor.handle(baseCmd, signal)).toEqual({ status: 'completed' })
      expect(await wakeBrowserClientPage('page-a', 999)).toBe(false)
      expect(await wakeBrowserClientPage('server-streamed-page', 22)).toBe(false)
      liveUrl = ORCA_BROWSER_BLANK_URL
      expect(await wakeBrowserClientPage('page-a', 22)).toBe(true)
      expect(events.join(',')).toBe('prepare:11,mount:11:g7,retire:11:g7,prepare:22,mount:22:g7')
      expect(base.dependencies.routeWebContents.navigateGuest).not.toHaveBeenCalled()
      meta(7, 5)
      expect(
        await run(2, {
          type: 'switchProfile',
          nextPageHostGeneration: 8,
          profile: { id: 'profile-b', scope: 'isolated', label: 'Work' }
        })
      ).toEqual({ status: 'completed' })
      expect(events.slice(-3)).toEqual(['prepare:22', 'mount:22:g8', 'retire:22:g7'])
      meta(8, 9)
      const reloaded = attach(22, false)
      expect(popoutWin.bridge.isCurrent()).toBe(false)
      expect(await wakeBrowserClientPage('page-a', 22)).toBe(true)
      expect(events.slice(-2)).toEqual(['prepare:22', 'mount:22:g8'])
      expect(lastRev).toBe(9)
      expect(base.dependencies.routeWebContents.navigateGuest).toHaveBeenLastCalledWith(
        expect.anything(),
        'https://example.com/docs'
      )
      expect(await wakeBrowserClientPage('page-a', 11)).toBe(true)
      expect(events.slice(-3)).toEqual(['retire:22:g8', 'prepare:11', 'mount:11:g8'])
      expect(pick()).toBe(22)
      const [closed] = await Promise.all([
        run(3, { type: 'closePage', targetAuthority: { ...baseCmd, pageHostGeneration: 8 } }, 8),
        wakeBrowserClientPage('page-a', 22)
      ])
      expect(closed).toEqual({ status: 'completed' })
      expect(executor.hostsPage('page-a')).toBe(false)
      reloaded.destroy()
      expect(bridges.hasCurrentRenderer(22)).toBe(false)
      expect(pick()).toBe(11)
    } finally {
      await Promise.all([base.executor.close(), executor.close()])
      bridges.dispose()
    }
  })
})
