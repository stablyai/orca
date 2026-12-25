import { describe, expect, it, vi } from 'vitest'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { BrowserClientPageRendererRequest } from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { BrowserClientPageCommandExecutor } from '../execution/browser-client-page-command-executor'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import { BrowserClientPageRendererBridgeRegistry } from '../renderer/browser-client-page-renderer-bridge'
import { pickPageRenderer } from '../renderer/browser-client-page-renderer-contract'
import type { BrowserClientPageRendererReplyEvent } from '../renderer/browser-client-page-renderer-reply-admission'
import { wakeBrowserClientPage as wake } from './browser-client-page-memory-registry'

describe('BrowserClientPageMemorySaver cross-window relocation', () => {
  it('relocates live/reloaded pages across windows, preserves URL/affinity, and avoids close deadlock', async () => {
    const events: string[] = []
    let guestId = 100
    let liveUrl: string | undefined
    let holdNav: (() => void) | undefined
    const listeners = new Set<(e: BrowserClientPageRendererReplyEvent, r: unknown) => void>()
    const bridges = new BrowserClientPageRendererBridgeRegistry({
      timeoutMs: 1_000,
      transport: {
        onReply: (f) => void listeners.add(f),
        offReply: (f) => void listeners.delete(f)
      }
    })
    const base = createHarness()
    const nav = base.dependencies.routeWebContents.navigateGuest
    const attach = (id: number, primary: boolean) => {
      const frame = {}
      let dead = false
      const ep = {
        get id() {
          if (dead) {
            throw new Error('dead')
          }
          return id
        },
        mainFrame: frame,
        isDestroyed: () => dead,
        send: (_ch: string, payload: unknown) => {
          const req = BrowserClientPageRendererRequest.parse(payload)
          const { requestId, page } = req
          events.push(`${req.type === 'mountPage' ? 'm' : 'r'}:${id}:g${page.pageHostGeneration}`)
          const reply =
            req.type === 'mountPage'
              ? { requestId, page, type: 'mounted', webContentsId: ++guestId }
              : { requestId, page, type: 'retired' }
          queueMicrotask(() =>
            listeners.forEach((f) => f({ sender: ep, senderFrame: frame }, reply))
          )
        }
      }
      bridges.attachRenderer(ep, { primary })
      return () => ((dead = true), bridges.retireRenderer(ep))
    }
    attach(11, true)
    attach(22, false)
    const executor = new BrowserClientPageCommandExecutor({
      ...base.dependencies,
      selectRenderer: bridges.selectRenderer,
      readGuestUrl: () => liveUrl,
      guestBinding: { ...base.dependencies.guestBinding, bindReplacement: vi.fn() },
      routeSessions: {
        preparePage: vi.fn(async ({ rendererWebContentsId: r, identity }) => {
          events.push(`p:${r}`)
          const h = (identity.browserProfileId === 'profile-b' ? 'b' : 'a').repeat(64)
          return { partition: `persist:orca-browser-v1-${h}`, release: vi.fn() }
        })
      }
    })
    const signal = new AbortController().signal
    const baseCmd = createCommand('createPage')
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
      expect(await executor.handle(baseCmd, signal)).toEqual({ status: 'completed' })
      expect(await wake('page-a', 999)).toBe(false)
      expect(await wake('server-streamed-page', 22)).toBe(false)
      liveUrl = ORCA_BROWSER_BLANK_URL
      expect(await wake('page-a', 22, 7)).toBe(true)
      expect(events.join(',')).toBe('p:11,m:11:g7,r:11:g7,p:22,m:22:g7')
      expect(nav).not.toHaveBeenCalled()
      await run(2, { type: 'navigate', url: 'https://example.com/docs' })
      await run(3, {
        type: 'switchProfile',
        nextPageHostGeneration: 8,
        profile: { id: 'profile-b', scope: 'isolated', label: 'Work' }
      })
      expect(events.slice(-3)).toEqual(['p:22', 'm:22:g8', 'r:22:g7'])
      expect(await wake('page-a', 11, 7)).toBe(false)
      const destroyPopout = attach(22, false)
      expect(await wake('page-a', 22, 8)).toBe(true)
      expect(events.slice(-2)).toEqual(['p:22', 'm:22:g8'])
      expect(nav).toHaveBeenLastCalledWith(expect.anything(), 'https://example.com/docs')
      const longUrl = `https://example.com/${'x'.repeat(8_200)}`
      liveUrl = longUrl
      vi.mocked(nav).mockImplementationOnce(() => new Promise((r) => (holdNav = () => r(false))))
      expect(await wake('page-a', 11, 8)).toBe(true)
      liveUrl = ORCA_BROWSER_BLANK_URL
      expect(await wake('page-a', 22, 8)).toBe(true)
      holdNav?.()
      expect(nav).toHaveBeenLastCalledWith(expect.anything(), longUrl)
      vi.mocked(nav).mockImplementationOnce(() => new Promise((r) => (holdNav = () => r(false))))
      expect(await wake('page-a', 11, 8)).toBe(true)
      holdNav?.()
      await vi.waitFor(() => expect(events.at(-1)).toBe('r:11:g8'))
      expect(await wake('page-a', 11, 8)).toBe(true)
      const [closed] = await Promise.all([
        run(4, { type: 'closePage', targetAuthority: { ...baseCmd, pageHostGeneration: 8 } }, 8),
        wake('page-a', 22, 8)
      ])
      expect(closed).toEqual({ status: 'completed' })
      expect(executor.hostsPage('page-a')).toBe(false)
      destroyPopout()
      expect(bridges.hasCurrentRenderer(22)).toBe(false)
      expect(pickPageRenderer(bridges.selectRenderer, 22).rendererWebContentsId).toBe(11)
    } finally {
      await Promise.all([base.executor.close(), executor.close()])
      bridges.dispose()
    }
  })
})
