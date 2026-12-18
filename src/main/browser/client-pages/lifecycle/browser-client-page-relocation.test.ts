import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { TOPO_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import { BrowserClientPageRendererRequest } from '../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import {
  BROWSER_GUEST_PROTECTION_CHALLENGE,
  BROWSER_GUEST_PROTECTION_REPORT
} from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import { installBrowserGuestDiscardProtection } from '../../guest-lifecycle/manager/registration/browser-guest-discard-protection'
import { installBrowserGuestUnloadPolicy } from '../../guest-lifecycle/navigation/browser-guest-unload-policy'
import { BrowserClientPageCommandExecutor } from '../execution/browser-client-page-command-executor'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import { BrowserClientPageRendererBridgeRegistry } from '../renderer/browser-client-page-renderer-bridge'
import { pickPageRenderer } from '../renderer/browser-client-page-renderer-contract'
import type { BrowserClientPageRendererReplyEvent } from '../renderer/browser-client-page-renderer-reply-admission'
import {
  cancelClientPageRelocationForSource,
  hasProtectedClientPagesInRenderer,
  wakeBrowserClientPage as wake,
  wakeBrowserClientPageOutcome as wakeOutcome
} from './browser-client-page-memory-registry'

const EMPTY_GET_PAGE_STATE = Buffer.from([4, 0, 0, 0, 30, 0, 0, 0]).toString('base64')

function makeFormPostPageState(): string {
  const typeBuf = Buffer.from('text/plain', 'utf16le')
  const buf = Buffer.alloc(8 + 56 + typeBuf.length)
  buf.writeUInt32LE(buf.length - 4, 0)
  buf.writeInt32LE(30, 4)
  const at = 8 + 56
  buf.writeUInt32LE(32, at - 56)
  buf.writeBigUInt64LE(24n, at - 48)
  buf.writeUInt32LE(16, at - 24)
  buf.writeBigUInt64LE(8n, at - 16)
  buf.writeUInt32LE(8 + typeBuf.length, at - 8)
  buf.writeUInt32LE('text/plain'.length, at - 4)
  typeBuf.copy(buf, at)
  return buf.toString('base64')
}

const FORM_POST_PAGE_STATE = makeFormPostPageState()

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
          return { partition: `persist:topo-browser-v1-${h}`, release: vi.fn() }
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
      liveUrl = TOPO_BROWSER_BLANK_URL
      expect(await wake('page-a', 22, 7)).toBe(true)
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
      liveUrl = TOPO_BROWSER_BLANK_URL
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

  it('protects unsaved edits, POST, and beforeunload across moves without blocking clean/loading/media pages or breaking command/cancel/retry races', async () => {
    type GuestFixture = {
      guest: Electron.WebContents
      setDirty: (dirty: boolean) => void
      setBeforeUnload: (mode: 'allow' | 'prevent' | 'hold') => void
      releaseHeldBeforeUnload: (proceed: boolean) => void
      setPost: (post: boolean) => void
      setLoading: (loading: boolean, mainFrame?: boolean) => void
      setMediaOrDevtools: (active: boolean) => void
      dispose: () => void
    }
    const guests = new Map<number, GuestFixture>()
    const createGuest = (id: number, initialUrl: string): GuestFixture => {
      const events = new EventEmitter()
      let url = initialUrl
      let dirty = false
      let destroyed = false
      let post = false
      let loading = false
      let loadingMainFrame = false
      let mediaOrDevtools = false
      let beforeUnloadMode: 'allow' | 'prevent' | 'hold' = 'allow'
      let heldBeforeUnload: ((proceed: boolean) => void) | null = null
      let lastChallenge: string | null = null
      const mainFrame: {
        framesInSubtree: unknown[]
        send: (channel: string, generation: string) => void
      } = {
        framesInSubtree: [],
        send: (channel, generation) => {
          if (channel !== BROWSER_GUEST_PROTECTION_CHALLENGE) {
            return
          }
          lastChallenge = generation
          queueMicrotask(() => {
            if (!destroyed) {
              events.emit(
                'ipc-message',
                { sender: guest, senderFrame: mainFrame },
                BROWSER_GUEST_PROTECTION_REPORT,
                {
                  generation,
                  dirty,
                  pictureInPicture: mediaOrDevtools,
                  contentType: mediaOrDevtools ? 'application/pdf' : 'text/html'
                }
              )
            }
          })
        }
      }
      mainFrame.framesInSubtree = [mainFrame]
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deterministic WebContents fixture exercising real discard protection and unload policy.
      const guest = Object.assign(events, {
        id,
        mainFrame,
        getURL: () => url,
        isDestroyed: () => destroyed,
        isCrashed: () => false,
        isLoading: () => loading,
        isLoadingMainFrame: () => loadingMainFrame,
        isDevToolsOpened: () => mediaOrDevtools,
        isCurrentlyAudible: () => mediaOrDevtools,
        debugger: { isAttached: () => false },
        navigationHistory: {
          getActiveIndex: () => 0,
          getEntryAtIndex: () => ({
            url,
            title: '',
            pageState: post ? FORM_POST_PAGE_STATE : EMPTY_GET_PAGE_STATE
          })
        },
        close: ({ waitForBeforeUnload }: { waitForBeforeUnload?: boolean } = {}) => {
          if (destroyed) {
            return
          }
          if (waitForBeforeUnload) {
            if (beforeUnloadMode === 'prevent') {
              events.emit('will-prevent-unload', { preventDefault: () => {} })
              events.emit('-before-unload-fired', { preventDefault: () => {} }, false)
              return
            }
            if (beforeUnloadMode === 'hold') {
              heldBeforeUnload = (proceed) => {
                heldBeforeUnload = null
                if (!proceed) {
                  events.emit('will-prevent-unload', { preventDefault: () => {} })
                }
                events.emit('-before-unload-fired', { preventDefault: () => {} }, proceed)
              }
              return
            }
            events.emit('-before-unload-fired', { preventDefault: () => {} }, true)
            return
          }
          events.emit('close')
          destroyed = true
          events.emit('destroyed')
        }
      }) as unknown as Electron.WebContents
      const stopProtection = installBrowserGuestDiscardProtection(guest, () => {})
      const stopUnload = installBrowserGuestUnloadPolicy(guest)
      events.emit('dom-ready')
      const fixture: GuestFixture = {
        guest,
        setDirty: (next) => {
          dirty = next
          if (lastChallenge) {
            events.emit(
              'ipc-message',
              { sender: guest, senderFrame: mainFrame },
              BROWSER_GUEST_PROTECTION_REPORT,
              {
                generation: lastChallenge,
                dirty,
                pictureInPicture: mediaOrDevtools,
                contentType: mediaOrDevtools ? 'application/pdf' : 'text/html'
              }
            )
          }
        },
        setBeforeUnload: (mode) => {
          beforeUnloadMode = mode
        },
        releaseHeldBeforeUnload: (proceed) => {
          heldBeforeUnload?.(proceed)
        },
        setPost: (next) => {
          post = next
        },
        setLoading: (next, mainFrame = next) => {
          loading = next
          loadingMainFrame = mainFrame
        },
        setMediaOrDevtools: (next) => {
          mediaOrDevtools = next
        },
        dispose: () => {
          stopProtection()
          stopUnload()
        }
      }
      guests.set(id, fixture)
      return fixture
    }

    const events: string[] = []
    let nextGuestId = 200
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
      const ep = {
        id,
        mainFrame: frame,
        isDestroyed: () => false,
        send: (_ch: string, payload: unknown) => {
          const req = BrowserClientPageRendererRequest.parse(payload)
          const { requestId, page } = req
          events.push(`${req.type === 'mountPage' ? 'm' : 'r'}:${id}:g${page.pageHostGeneration}`)
          const reply =
            req.type === 'mountPage'
              ? { requestId, page, type: 'mounted', webContentsId: ++nextGuestId }
              : { requestId, page, type: 'retired' }
          queueMicrotask(() =>
            listeners.forEach((f) => f({ sender: ep, senderFrame: frame }, reply))
          )
        }
      }
      bridges.attachRenderer(ep, { primary })
      return () => bridges.retireRenderer(ep)
    }
    attach(11, true)
    attach(22, false)
    attach(33, false)
    const executor = new BrowserClientPageCommandExecutor({
      ...base.dependencies,
      selectRenderer: bridges.selectRenderer,
      readGuest: (id) => {
        const g = guests.get(id)?.guest
        return g && !g.isDestroyed() ? g : undefined
      }
    })
    const signal = new AbortController().signal
    const baseCmd = createCommand('createPage')
    try {
      expect(await executor.handle(baseCmd, signal)).toEqual({ status: 'completed' })

      // 1. Fresh about:blank tab relocates cleanly (#71619).
      createGuest(201, 'about:blank')
      await new Promise((r) => setTimeout(r, 0))
      expect(await wakeOutcome('page-a', 22, 7)).toBe('woken')
      expect(events.slice(-2)).toEqual(['r:11:g7', 'm:22:g7'])

      // 2. Clean page that is loading, playing audio, showing PDF/PiP, or open in DevTools relocates cleanly (#71619).
      const g202 = createGuest(202, 'https://example.com/video-pdf')
      await new Promise((r) => setTimeout(r, 0))
      g202.setMediaOrDevtools(true)
      g202.setLoading(true)
      expect(await hasProtectedClientPagesInRenderer(22, ['page-a'])).toBe(false)
      vi.mocked(nav).mockImplementationOnce(() => new Promise((r) => (holdNav = () => r(true))))
      expect(await wakeOutcome('page-a', 11, 7)).toBe('woken')

      // 3. Unsaved DOM edits protect the source guest (including while reopening is still in flight!).
      const g203 = createGuest(203, 'https://example.com/form')
      await new Promise((r) => setTimeout(r, 0))
      g203.setDirty(true)
      const countBeforeDirty = events.length
      expect(await wakeOutcome('page-a', 22, 7)).toBe('protected')
      expect(await hasProtectedClientPagesInRenderer(11, ['page-a'])).toBe(true)
      expect(g203.guest.isDestroyed()).toBe(false)
      expect(events.length).toBe(countBeforeDirty)
      holdNav?.()
      await new Promise((r) => setTimeout(r, 0))

      // 4. Explicit force: true ("Reopen here") relocates the edited page.
      expect(await wakeOutcome('page-a', 22, 7, { force: true })).toBe('woken')
      expect(nav).toHaveBeenLastCalledWith(expect.anything(), 'https://example.com/form')

      // 5. Beforeunload refusal and form POST protect the source guest and report protected for closing pop-outs.
      const g204 = createGuest(204, 'https://example.com/draft')
      await new Promise((r) => setTimeout(r, 0))
      g204.setBeforeUnload('prevent')
      expect(await wakeOutcome('page-a', 11, 7)).toBe('protected')
      expect(await hasProtectedClientPagesInRenderer(22, ['page-a'])).toBe(true)
      expect(g204.guest.isDestroyed()).toBe(false)

      g204.setBeforeUnload('allow')
      g204.setPost(true)
      expect(await wakeOutcome('page-a', 11, 7)).toBe('protected')
      expect(await hasProtectedClientPagesInRenderer(22, ['page-a'])).toBe(true)
      expect(g204.guest.isDestroyed()).toBe(false)

      // 6. Clean page after navigating away from POST relocates cleanly even if a subframe navigates mid-probe.
      g204.setPost(false)
      g204.guest.emit('did-navigate', {}, 'https://example.com/clean')
      g204.guest.emit('dom-ready')
      await new Promise((r) => setTimeout(r, 0))
      g204.setBeforeUnload('hold')
      const probeWithSubframeNav = wakeOutcome('page-a', 11, 7)
      await new Promise((r) => setTimeout(r, 0))
      g204.guest.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
      g204.releaseHeldBeforeUnload(true)
      expect(await probeWithSubframeNav).toBe('woken')

      // 7. Slow async command AND back-to-back commands arriving mid-probe abort probe, finish executing, and relocation retries cleanly.
      const g205 = createGuest(205, 'https://example.com/agent')
      await new Promise((r) => setTimeout(r, 0))
      // Subresource loading (isLoading=true, isLoadingMainFrame=false) still checks beforeunload.
      g205.setLoading(true, false)
      g205.setBeforeUnload('prevent')
      expect(await wakeOutcome('page-a', 22, 7)).toBe('protected')
      g205.setLoading(false, false)
      // Slow/hung beforeunload reply fails safe as protected.
      g205.setBeforeUnload('hold')
      const timedOutProtected = hasProtectedClientPagesInRenderer(11, ['page-a'])
      expect(await timedOutProtected).toBe(true)
      g205.releaseHeldBeforeUnload(true)
      await new Promise((r) => setTimeout(r, 0))

      const executeAutomation = base.dependencies.executeAutomation
      let releaseSlowCmd: (() => void) | undefined
      vi.mocked(executeAutomation)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              releaseSlowCmd = () => resolve({ clicked: 'slow-1' })
            })
        )
        .mockImplementationOnce(async () => ({ clicked: 'fast-2' }))
      g205.setBeforeUnload('hold')
      const moveDuringCmd = wakeOutcome('page-a', 22, 7)
      await new Promise((r) => setTimeout(r, 0))
      const cmd1 = executor.handle(
        {
          ...baseCmd,
          commandSequence: 2,
          commandId: 'auto-slow-1',
          command: { type: 'automation', method: 'browser.snapshot', params: {} }
        },
        signal
      )
      await new Promise((r) => setTimeout(r, 0))
      const cmd2 = executor.handle(
        {
          ...baseCmd,
          commandSequence: 3,
          commandId: 'auto-fast-2',
          command: { type: 'automation', method: 'browser.snapshot', params: {} }
        },
        signal
      )
      await new Promise((r) => setTimeout(r, 0))
      g205.setBeforeUnload('allow')
      g205.releaseHeldBeforeUnload(true)
      await vi.waitFor(() => expect(releaseSlowCmd).toBeTypeOf('function'))
      releaseSlowCmd?.()
      expect(await cmd1).toEqual({ status: 'completed', value: { clicked: 'slow-1' } })
      expect(await cmd2).toEqual({ status: 'completed', value: { clicked: 'fast-2' } })
      expect(await moveDuringCmd).toBe('woken')

      // 8. Moving straight back (source window reports visible=true) cancels an in-flight probe without closing the guest.
      const g206 = createGuest(206, 'https://example.com/back')
      await new Promise((r) => setTimeout(r, 0))
      g206.setBeforeUnload('hold')
      const moveToMain = wakeOutcome('page-a', 11, 7)
      await new Promise((r) => setTimeout(r, 0))
      cancelClientPageRelocationForSource('page-a', 22)
      expect(await moveToMain).toBe('unavailable')
      expect(g206.guest.isDestroyed()).toBe(false)

      // 9. Concurrent waiters resuming when a cancelled probe clears the slot never bypass a live beforeunload refusal.
      g206.setBeforeUnload('prevent')
      const competingCheck = hasProtectedClientPagesInRenderer(22, ['page-a'])
      const moveToThirdBlocked = wakeOutcome('page-a', 33, 7)
      await new Promise((r) => setTimeout(r, 0))
      g206.releaseHeldBeforeUnload(true)
      expect(await competingCheck).toBe(true)
      expect(await moveToThirdBlocked).toBe('protected')
      expect(g206.guest.isDestroyed()).toBe(false)

      // Once clean, moving to Window 3 succeeds.
      g206.setBeforeUnload('allow')
      expect(await wakeOutcome('page-a', 33, 7)).toBe('woken')

      // 10. Concurrent closePage aborts an in-flight relocation probe without deadlock.
      const g207 = createGuest(207, 'https://example.com/close')
      await new Promise((r) => setTimeout(r, 0))
      g207.setBeforeUnload('hold')
      const moveBeforeClose = wakeOutcome('page-a', 11, 7)
      await new Promise((r) => setTimeout(r, 0))
      const closeResult = await executor.handle(
        {
          ...baseCmd,
          commandSequence: 4,
          commandId: 'close-mid-probe',
          command: { type: 'closePage', targetAuthority: { ...baseCmd, pageHostGeneration: 7 } }
        },
        signal
      )
      expect(closeResult).toEqual({ status: 'completed' })
      expect(await moveBeforeClose).toBe('unavailable')
      expect(executor.hostsPage('page-a')).toBe(false)
    } finally {
      for (const fixture of guests.values()) {
        fixture.dispose()
      }
      await Promise.all([base.executor.close(), executor.close()])
      bridges.dispose()
    }
  })
})
