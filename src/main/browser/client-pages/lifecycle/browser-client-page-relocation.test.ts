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
import { owners as guestLatches } from '../../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import {
  hasUnsavedBrowserClientPageInRenderer as hasUnsavedIn,
  wakeBrowserClientPage as wake
} from './browser-client-page-memory-registry'

const guests = vi.hoisted(() => new Map<number, Electron.WebContents>())
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => guests.get(id) } }))

describe('BrowserClientPageMemorySaver cross-window relocation', () => {
  it('relocates live/reloaded pages across windows, preserves URL/revision/affinity, and avoids close deadlock', async () => {
    const events: string[] = []
    let lastRev: number | undefined
    let guestId = 100
    let liveUrl: string | undefined
    let holdNav: (() => void) | undefined
    let onRetire: (() => void) | undefined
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
              ? ((lastRev = req.metadataRevision),
                { requestId, page, type: 'mounted', webContentsId: ++guestId })
              : (onRetire?.(), { requestId, page, type: 'retired' })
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
    const meta = (pageHostGeneration: number, revision: number) =>
      executor.recordPublishedPageUrl({
        ...baseCmd,
        pageHostGeneration,
        revision,
        url: 'https://example.com/docs',
        title: 'Docs',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        faviconUrl: null
      })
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
      // Unsaved edits keep the guest in its window until the user forces the move.
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the latch reader only calls these two methods before it finds the edit flag.
      const edited = { isDestroyed: () => false, isCrashed: () => false } as Electron.WebContents
      guests.set(101, edited)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an edited latch answers before any other field is read.
      guestLatches.set(edited, { currentEdited: true } as never)
      expect(await wake('page-a', 22, 7)).toBe('protected')
      expect([hasUnsavedIn(11), hasUnsavedIn(22)]).toEqual([true, false])
      expect(events.join(',')).toBe('p:11,m:11:g7')
      expect(await wake('page-a', 22, 7, true)).toBe(true)
      expect(events.join(',')).toBe('p:11,m:11:g7,r:11:g7,p:22,m:22:g7')
      expect(nav).not.toHaveBeenCalled()
      meta(7, 5)
      await run(2, {
        type: 'switchProfile',
        nextPageHostGeneration: 8,
        profile: { id: 'profile-b', scope: 'isolated', label: 'Work' }
      })
      expect(events.slice(-3)).toEqual(['p:22', 'm:22:g8', 'r:22:g7'])
      expect(await wake('page-a', 11, 7)).toBe(false)
      meta(8, 9)
      const destroyPopout = attach(22, false)
      expect(await wake('page-a', 22, 8)).toBe(true)
      expect(events.slice(-2)).toEqual(['p:22', 'm:22:g8'])
      expect(lastRev).toBe(9)
      expect(nav).toHaveBeenLastCalledWith(expect.anything(), 'https://example.com/docs')
      const longUrl = `https://example.com/${'x'.repeat(8_200)}`
      liveUrl = longUrl
      vi.mocked(nav).mockImplementationOnce(() => new Promise((r) => (holdNav = () => r(false))))
      onRetire = () => ((onRetire = undefined), meta(8, 12))
      expect(await wake('page-a', 11, 8)).toBe(true)
      expect(lastRev).toBe(12)
      liveUrl = ORCA_BROWSER_BLANK_URL
      expect(await wake('page-a', 22, 8)).toBe(true)
      holdNav?.()
      expect(nav).toHaveBeenLastCalledWith(expect.anything(), longUrl)
      vi.mocked(nav).mockImplementationOnce(() => new Promise((r) => (holdNav = () => r(false))))
      expect(await wake('page-a', 11, 8)).toBe(true)
      meta(8, 15)
      holdNav?.()
      await vi.waitFor(() => expect(events.at(-1)).toBe('r:11:g8'))
      expect(await wake('page-a', 11, 8)).toBe(true)
      expect(lastRev).toBe(15)
      const [closed] = await Promise.all([
        run(3, { type: 'closePage', targetAuthority: { ...baseCmd, pageHostGeneration: 8 } }, 8),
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
