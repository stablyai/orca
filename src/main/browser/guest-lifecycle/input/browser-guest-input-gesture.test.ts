import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

type ViewBounds = { x: number; y: number; width: number; height: number }

type ChildViewSnapshot = { webContents: WebContents; bounds: ViewBounds | null }

type ShowSnapshot = {
  childViews: ChildViewSnapshot[]
  title: string
}

type FakePopupWindowRecord = {
  isDestroyed: () => boolean
  showSnapshots: ShowSnapshot[]
  childViews: ChildViewSnapshot[]
  title: string
}

const electronMocks = vi.hoisted(
  (): {
    focusedWindow: unknown
    windows: FakePopupWindowRecord[]
    onShow: (() => void) | null
  } => ({
    focusedWindow: null,
    windows: [],
    onShow: null
  })
)

vi.mock('electron', async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')
  class FakeWebContentsView {
    readonly webContents: WebContents
    bounds: ViewBounds | null = null
    constructor(options?: { webContents?: WebContents }) {
      if (options?.webContents) {
        this.webContents = options.webContents
      } else {
        let destroyed = false
        const wc = Object.assign(new NodeEventEmitter(), {
          id: 999,
          isDestroyed: () => destroyed,
          close: () => {
            destroyed = true
          },
          loadURL: async () => {},
          executeJavaScript: async () => {},
          getURL: () => 'about:blank'
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the origin-bar WebContents subset used by openPopupWithOriginBar.
        this.webContents = wc as unknown as WebContents
      }
    }
    setBounds = (bounds: ViewBounds) => {
      this.bounds = bounds
    }
  }
  class FakeBaseWindow extends NodeEventEmitter {
    static getFocusedWindow = () => electronMocks.focusedWindow
    private destroyed = false
    title: string
    readonly childViews: FakeWebContentsView[] = []
    readonly showSnapshots: ShowSnapshot[] = []
    readonly contentView = Object.assign(new NodeEventEmitter(), {
      addChildView: (view: FakeWebContentsView) => {
        this.childViews.push(view)
      }
    })
    constructor(options?: { title?: string }) {
      super()
      this.title = options?.title ?? ''
      electronMocks.windows.push(this)
    }
    getBounds = () => ({ x: 0, y: 0, width: 800, height: 634 })
    getContentBounds = () => ({ x: 0, y: 0, width: 800, height: 634 })
    setPosition = () => {}
    setTitle = (title: string) => {
      this.title = title
    }
    show = () => {
      electronMocks.onShow?.()
      this.showSnapshots.push({
        childViews: this.childViews.map((view) => ({
          webContents: view.webContents,
          bounds: view.bounds ? { ...view.bounds } : null
        })),
        title: this.title
      })
    }
    showInactive = () => {}
    moveTop = () => {}
    isDestroyed = () => this.destroyed
    close = () => {
      this.destroyed = true
      this.emit('closed')
    }
  }
  return {
    app: { on: () => {}, off: () => {} },
    BaseWindow: FakeBaseWindow,
    BrowserWindow: { fromWebContents: () => null },
    WebContentsView: FakeWebContentsView,
    shell: { openExternal: async () => {} },
    webContents: { getAllWebContents: () => [] }
  }
})

import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { sendOffscreenPagePointerInput } from '../../cdp/input/offscreen-frame-pointer-route'
import {
  isAgentInjectingInput,
  withAgentInputInjection
} from '../../cdp/input/agent-input-injection'
import {
  forgetBrowserGuestInputGestures,
  getLastBrowserGuestInputInSession,
  getLastDesktopUserInputStartedAt,
  isRecentBrowserGuestPopupInput,
  trackBrowserGuestInputGesture
} from './browser-guest-input-gesture'
import { BrowserGuestPopups } from '../manager/popups/browser-guest-popups'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from '../popups/browser-guest-noopener-popup'
import { isSystemBrowserChordPopupRequest } from '../popups/browser-popup-new-tab-intent'
import { openPopupWithOriginBar } from '../popups/presentation/popup-origin-bar-window'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  electronMocks.focusedWindow = null
  electronMocks.windows = []
  electronMocks.onShow = null
})

function createFakeGuest(id = 42): { guest: WebContents; emitter: EventEmitter } {
  const emitter = new EventEmitter()
  let destroyed = false
  const fake: unknown = Object.assign(emitter, {
    id,
    session: {},
    isDestroyed: () => destroyed,
    setIgnoreMenuShortcuts: () => {},
    getURL: () => 'https://accounts.google.com/o/oauth2/auth',
    setWindowOpenHandler: () => {},
    stop: () => {},
    close: () => {
      destroyed = true
    },
    loadURL: async () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the WebContents subset read by trackBrowserGuestInputGesture, BrowserGuestPopups, openPopupWithOriginBar, and withAgentInputInjection.
  return { guest: fake as WebContents, emitter }
}

function createElectronEvent(): Electron.Event {
  let defaultPrevented = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron.Event for preventDefault observation.
  return {
    get defaultPrevented() {
      return defaultPrevented
    },
    preventDefault: () => {
      defaultPrevented = true
    }
  } as Electron.Event
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
}

describe('isSystemBrowserChordPopupRequest', () => {
  it('requires a desktop-user foreground-tab chord click without a POST body', () => {
    const desktopChord = { byAgent: false, fromThisDesktop: true, systemBrowserChord: true }
    expect(isSystemBrowserChordPopupRequest({ disposition: 'foreground-tab' }, desktopChord)).toBe(
      true
    )
    expect(isSystemBrowserChordPopupRequest({ disposition: 'background-tab' }, desktopChord)).toBe(
      false
    )
    expect(isSystemBrowserChordPopupRequest({ disposition: 'new-window' }, desktopChord)).toBe(
      false
    )
    expect(
      isSystemBrowserChordPopupRequest(
        { disposition: 'foreground-tab', postBody: { contentType: 'text/plain', data: [] } },
        desktopChord
      )
    ).toBe(false)
    expect(
      isSystemBrowserChordPopupRequest(
        { disposition: 'foreground-tab' },
        { byAgent: true, fromThisDesktop: false, systemBrowserChord: true }
      )
    ).toBe(false)
    expect(
      isSystemBrowserChordPopupRequest(
        { disposition: 'foreground-tab' },
        { byAgent: false, fromThisDesktop: true, systemBrowserChord: false }
      )
    ).toBe(false)
    expect(isSystemBrowserChordPopupRequest({ disposition: 'foreground-tab' }, null)).toBe(false)
  })
})

describe('trackBrowserGuestInputGesture noopener navigation matching', () => {
  it('matches target/features/method, keeps non-matches, and preserves sandbox', () => {
    const { guest, emitter } = createFakeGuest()
    Object.assign(guest, { getType: () => 'webview' })
    const gesture = trackBrowserGuestInputGesture(guest, { now: () => 1_000 })
    const url = 'https://auth.example.com/authorize'
    const send = (p: unknown, senderFrame?: unknown) =>
      emitter.emit('ipc-message', { senderFrame }, BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, p)
    type Req = { frameName?: string; features?: string; postBody?: Electron.PostBody | null }
    const resOf = (req: Req = {}) =>
      resolveGuestNoOpenerPopup({ source: guest, gesture, url, ...req })
    const open = (req?: Req) => {
      const r = resOf(req)
      return [r.isGuestNoOpener, r.preserveSandbox, r.suppressReferrer]
    }
    const blank = { kind: 'link', url, target: '_blank', suppressReferrer: true }
    const no = [false, false, false]
    const yes = [true, false, true]
    void (send(blank), expect(open({ frameName: 'oauth' })).toEqual(no))
    expect(open({ frameName: '', features: 'width=500' })).toEqual(no)
    expect(open({ frameName: '' })).toEqual(yes)
    expect(open({ frameName: '' })).toEqual(no)
    send({ kind: 'link', url, target: 'help', suppressReferrer: false })
    expect(open({ frameName: 'help' })).toEqual([true, false, false])
    send({ ...blank, kind: 'form' })
    expect(open({ postBody: { contentType: 'text/plain', data: [] } })).toEqual(no)
    void (emitter.emit('did-navigate'), expect(open({ frameName: '' })).toEqual(no))
    const frames: unknown[] = []
    const main = { frameTreeNodeId: 1, origin: 'https://app.example', parent: null, frames }
    const child = { frameTreeNodeId: 2, origin: 'null', parent: main, frames: [] }
    void (frames.push(child), Object.assign(guest, { mainFrame: main }))
    void (send(blank, main), send(null, child))
    expect(open({ frameName: '' })).toEqual(yes)
    void (send(blank, main), send(null, main))
    expect(open({ frameName: '' })).toEqual(no)
    expect(open({ features: 'noopener,width=400' })).toEqual([false, true, false])
    send({ kind: 'sandbox', restricted: false, safeOpaque: 1 }, main)
    expect(open({ features: 'noopener,width=400' })).toEqual([true, false, false])
    child.origin = 'https://embed.example'
    send({ kind: 'sandbox', restricted: true, safeOpaque: 0 }, main)
    const sb = resOf({ features: 'noopener,width=400' })
    let tab = false
    const pop = buildManagedGuestChildPopupResponse({
      guest,
      url,
      features: 'noopener,width=400',
      noOpener: sb,
      showWhenAppActive: false,
      hasOwner: () => true,
      tryOpenAsTabWithoutOpener: () => ((tab = true), true),
      createChildWindow: () => guest
    })
    void (pop.action === 'allow' && pop.createWindow?.({}))
    const got = [sb.isGuestNoOpener, sb.preserveSandbox, pop.action, tab]
    expect(got).toEqual([false, true, 'allow', false])
    void (send(blank, main), expect(open({ frameName: '' })).toEqual(yes))
    void (send(blank, child), expect(open({ frameName: '' })).toEqual([false, true, true]))
    gesture.dispose()
  })
})

describe('trackBrowserGuestInputGesture before-input-event and popup window', () => {
  it('tracks OOPIF keyDown once, rejects auto-repeat renewal after spend, and marks agent keys', async () => {
    let clock = 1_000
    const activations: boolean[] = []
    const { guest, emitter } = createFakeGuest(101)
    const gesture = trackBrowserGuestInputGesture(guest, {
      now: () => clock,
      onActivatingInput: (byAgent) => activations.push(byAgent)
    })

    // Main-frame keyDown + rawKeyDown only activates once.
    emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
    emitter.emit('input-event', {}, { type: 'rawKeyDown', modifiers: [] })
    await flushMicrotasks()
    expect(activations).toEqual([false])
    expect(getLastDesktopUserInputStartedAt(guest)).toBe(1_000)
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })
    expect(gesture.consume()).toBeNull()

    clock = 1_200
    emitter.emit('before-input-event', {}, { type: 'keyUp', key: 'Enter', isAutoRepeat: false })
    emitter.emit('before-input-event', {}, { type: 'mouseMove', isAutoRepeat: false })
    await flushMicrotasks()
    expect(activations).toEqual([false])
    expect(gesture.consume()).toBeNull()

    // Auto-repeat after a spent press must not renew consume/consumeForPopup, session timestamp, or callback.
    clock = 6_000
    emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: true })
    emitter.emit('input-event', {}, { type: 'char', modifiers: ['isautorepeat'] })
    await flushMicrotasks()
    expect(activations).toEqual([false])
    expect(getLastDesktopUserInputStartedAt(guest)).toBe(1_000)
    expect(getLastBrowserGuestInputInSession(guest.session)).toEqual({
      at: 1_000,
      startedAt: 1_000,
      byAgent: false,
      guestWebContentsId: 101
    })
    expect(gesture.consume()).toBeNull()
    expect(gesture.consumeForPopup()).toBeNull()

    // Non-key input-event types (touch) remain active.
    clock = 7_000
    emitter.emit('input-event', {}, { type: 'touchStart', modifiers: [] })
    expect(activations).toEqual([false, false])
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })

    const { guest: repeatOnlyGuest, emitter: repeatOnlyEmitter } = createFakeGuest(102)
    const repeatOnlyActivations: boolean[] = []
    const repeatOnlyGesture = trackBrowserGuestInputGesture(repeatOnlyGuest, {
      now: () => clock,
      onActivatingInput: (byAgent) => repeatOnlyActivations.push(byAgent)
    })
    repeatOnlyEmitter.emit(
      'before-input-event',
      {},
      { type: 'keyDown', key: ' ', isAutoRepeat: true }
    )
    await flushMicrotasks()
    expect(repeatOnlyActivations).toEqual([])
    expect(getLastDesktopUserInputStartedAt(repeatOnlyGuest)).toBeNull()
    expect(getLastBrowserGuestInputInSession(repeatOnlyGuest.session)).toBeNull()
    expect(repeatOnlyGesture.consumeForPopup()).toBeNull()
    repeatOnlyGesture.dispose()

    clock = 8_000
    await withAgentInputInjection(guest, async () => {
      emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
    })
    await flushMicrotasks()
    expect(activations).toEqual([false, false, true])
    expect(gesture.consume()).toEqual({
      byAgent: true,
      fromThisDesktop: false,
      systemBrowserChord: false
    })

    gesture.dispose()
    emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
    await flushMicrotasks()
    expect(activations).toEqual([false, false, true])
    expect(gesture.consume()).toBeNull()
  })

  it('ignores before-input-event keyDown cancelled by a later listener and preserves sync capture across microtasks', async () => {
    let clock = 1_000
    const activations: boolean[] = []
    const { guest, emitter } = createFakeGuest(104)
    const gesture = trackBrowserGuestInputGesture(guest, {
      now: () => clock,
      onActivatingInput: (byAgent) => activations.push(byAgent)
    })

    // Later listener cancels Escape (e.g., grab cancel or Orca shortcut).
    emitter.on('before-input-event', (event: Electron.Event, input: { key?: string }) => {
      if (input.key === 'Escape') {
        event.preventDefault()
      }
    })

    emitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Escape',
      isAutoRepeat: false
    })
    await flushMicrotasks()
    expect(activations).toEqual([])
    expect(getLastDesktopUserInputStartedAt(guest)).toBeNull()
    expect(getLastBrowserGuestInputInSession(guest.session)).toBeNull()
    expect(gesture.consume()).toBeNull()
    expect(gesture.consumeForPopup()).toBeNull()

    // Non-prevented keyDown still records cleanly and preserves synchronously captured timestamp.
    clock = 2_000
    emitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Enter',
      isAutoRepeat: false
    })
    clock = 2_500
    await flushMicrotasks()
    expect(activations).toEqual([false])
    expect(getLastDesktopUserInputStartedAt(guest)).toBe(2_000)
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })

    // Preserves byAgent: true even if withAgentInputInjection exits before the microtask commits.
    clock = 3_000
    let resolveRun!: () => void
    const runPromise = new Promise<void>((resolve) => {
      resolveRun = resolve
    })
    let markStarted!: () => void
    const runStarted = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const injection = withAgentInputInjection(guest, () => {
      markStarted()
      return runPromise
    })
    await runStarted
    expect(isAgentInjectingInput(guest)).toBe(true)
    resolveRun()
    emitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Enter',
      isAutoRepeat: false
    })
    await injection
    await flushMicrotasks()
    expect(isAgentInjectingInput(guest)).toBe(false)
    expect(activations).toEqual([false, true])
    expect(gesture.consume()).toEqual({
      byAgent: true,
      fromThisDesktop: false,
      systemBrowserChord: false
    })

    // Does not resurrect a forgotten gesture if forgetBrowserGuestInputGestures runs before the microtask.
    clock = 4_000
    emitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Enter',
      isAutoRepeat: false
    })
    forgetBrowserGuestInputGestures(guest)
    await flushMicrotasks()
    expect(activations).toEqual([false, true])
    expect(gesture.consume()).toBeNull()

    // Does not overwrite a newer synchronous gesture that committed before the microtask.
    clock = 5_000
    emitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Enter',
      isAutoRepeat: false
    })
    clock = 5_100
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    await flushMicrotasks()
    expect(activations).toEqual([false, true, false])
    expect(getLastDesktopUserInputStartedAt(guest)).toBe(5_100)
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })

    // Does not commit if disposed before the microtask runs.
    clock = 6_000
    emitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Enter',
      isAutoRepeat: false
    })
    gesture.dispose()
    await flushMicrotasks()
    expect(activations).toEqual([false, true, false])
    expect(gesture.consume()).toBeNull()

    // Does not commit if contents is destroyed before the microtask runs.
    const { guest: closingGuest, emitter: closingEmitter } = createFakeGuest(105)
    const closingActivations: boolean[] = []
    const closingGesture = trackBrowserGuestInputGesture(closingGuest, {
      now: () => clock,
      onActivatingInput: (byAgent) => closingActivations.push(byAgent)
    })
    closingEmitter.emit('before-input-event', createElectronEvent(), {
      type: 'keyDown',
      key: 'Enter',
      isAutoRepeat: false
    })
    closingGuest.close()
    await flushMicrotasks()
    expect(closingActivations).toEqual([])
    expect(closingGesture.consume()).toBeNull()
    closingGesture.dispose()
  })

  it('allows late 1,001-4,500ms human popup gestures while keeping consume() strictly at 1s', () => {
    expect(isRecentBrowserGuestPopupInput(1_000, 5_500)).toBe(true)
    expect(isRecentBrowserGuestPopupInput(1_000, 5_501)).toBe(false)
    expect(isRecentBrowserGuestPopupInput(1_000, 999)).toBe(false)

    let clock = 1_000
    const { guest, emitter } = createFakeGuest(103)
    const gesture = trackBrowserGuestInputGesture(guest, { now: () => clock })

    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 2_000
    expect(gesture.consumeForPopup()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false,
      late: false
    })
    expect(gesture.consumeForPopup()).toBeNull()

    clock = 10_000
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 11_001
    expect(gesture.consume()).toBeNull()

    clock = 20_000
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 21_001
    expect(gesture.consumeForPopup()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false,
      late: true
    })
    expect(gesture.consumeForPopup()).toBeNull()

    clock = 30_000
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 34_500
    expect(gesture.consumeForPopup()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false,
      late: true
    })

    clock = 40_000
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 44_501
    expect(gesture.consumeForPopup()).toBeNull()

    gesture.dispose()
  })

  it('tracks injected input-event keyDown/rawKeyDown without before-input-event and ignores native ones', async () => {
    let clock = 1_000
    const activations: boolean[] = []
    const { guest, emitter } = createFakeGuest(106)
    const gesture = trackBrowserGuestInputGesture(guest, {
      now: () => clock,
      onActivatingInput: (byAgent) => activations.push(byAgent)
    })

    // Native keyDown/rawKeyDown on input-event without before-input-event stays ignored (no duplicate delivery).
    emitter.emit('input-event', {}, { type: 'keyDown', modifiers: [] })
    emitter.emit('input-event', {}, { type: 'rawKeyDown', modifiers: [] })
    expect(activations).toEqual([])
    expect(gesture.consume()).toBeNull()
    expect(gesture.consumeForPopup()).toBeNull()

    // Injected keyDown via input-event only supersedes a prior user click and marks byAgent: true.
    clock = 2_000
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 2_100
    await withAgentInputInjection(guest, async () => {
      emitter.emit('input-event', {}, { type: 'keyDown', modifiers: [] })
    })
    expect(activations).toEqual([false, true])
    expect(getLastDesktopUserInputStartedAt(guest)).toBe(2_000)
    expect(getLastBrowserGuestInputInSession(guest.session)).toEqual({
      at: 2_100,
      startedAt: 2_100,
      byAgent: true,
      guestWebContentsId: 106
    })
    expect(gesture.consume()).toEqual({
      byAgent: true,
      fromThisDesktop: false,
      systemBrowserChord: false
    })

    // Injected rawKeyDown via input-event only supersedes a prior user click for consumeForPopup() too.
    clock = 3_000
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    clock = 3_100
    await withAgentInputInjection(guest, async () => {
      emitter.emit('input-event', {}, { type: 'rawKeyDown', modifiers: [] })
    })
    expect(activations).toEqual([false, true, false, true])
    expect(gesture.consumeForPopup()).toEqual({
      byAgent: true,
      fromThisDesktop: false,
      systemBrowserChord: false,
      late: false
    })

    // Auto-repeat injected keyDown/rawKeyDown on input-event is still ignored.
    clock = 4_000
    await withAgentInputInjection(guest, async () => {
      emitter.emit('input-event', {}, { type: 'keyDown', modifiers: ['isautorepeat'] })
      emitter.emit('input-event', {}, { type: 'rawKeyDown', modifiers: ['isautorepeat'] })
    })
    expect(activations).toEqual([false, true, false, true])
    expect(gesture.consume()).toBeNull()
    expect(gesture.consumeForPopup()).toBeNull()

    gesture.dispose()
  })
})

describe('BrowserGuestPopups managed popup presentation', () => {
  it('sets showWhenAppActive from fresh, late focused/unfocused/agent-led, and agent input', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(100_000)

    const { guest, emitter } = createFakeGuest(201)
    const { guest: childGuest } = createFakeGuest(202)
    let openHandler: Parameters<WebContents['setWindowOpenHandler']>[0] | null = null
    Object.assign(guest, {
      getType: () => 'webview',
      setWindowOpenHandler: (handler: Parameters<WebContents['setWindowOpenHandler']>[0]) => {
        openHandler = handler
      }
    })

    let agentLed = false
    const observedShowWhenAppActive: boolean[] = []
    const popups = new BrowserGuestPopups({
      guests: {
        popupOwner: () => ({
          browserTabId: 'tab-1',
          rootGuestWebContentsId: guest.id
        }),
        resolvePagePromptTarget: () => null
      },
      popupWindows: {
        attachPopupGuestPolicies: () => {},
        createPopupChildWindowWithOriginBar: (_opener, _url, options) => {
          observedShowWhenAppActive.push(Boolean(options.showWhenAppActive))
          return childGuest
        }
      },
      linkTabs: {
        allowsNamedTabPopup: () => false,
        isPopupShownToViewers: () => false,
        openLinkInOrcaTab: () => false
      },
      control: {
        creditPageInput: () => {},
        releaseAgentLead: () => {},
        inheritAgentLead: () => {},
        isAgentLedGuest: () => agentLed,
        isAgentLeadingGuest: () => agentLed,
        isAgentCommandShownHere: () => false
      },
      downloadClaims: {
        isAwaitingFrom: () => false
      },
      guestEvents: {
        reportPopup: () => {}
      }
    })
    const dispose = popups.install(guest)

    const triggerPopup = (): boolean | undefined => {
      if (!openHandler) {
        throw new Error('window open handler not installed')
      }
      const response = openHandler({
        url: 'https://accounts.google.com/o/oauth2/auth',
        frameName: 'oauth',
        disposition: 'new-window',
        features: 'width=500,height=600',
        referrer: { url: 'https://app.example', policy: 'default' }
      })
      if (response.action !== 'allow' || !response.createWindow) {
        throw new Error('expected managed child popup response')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes Electron's untyped adopted webContents option.
      response.createWindow({ webContents: childGuest } as Electron.BrowserWindowConstructorOptions)
      return observedShowWhenAppActive.at(-1)
    }

    // Fresh human mouse click (<=1s) shows immediately even without querying focus.
    electronMocks.focusedWindow = null
    agentLed = false
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    vi.advanceTimersByTime(500)
    expect(triggerPopup()).toBe(false)

    // Fresh human OOPIF keyDown (<=1s) shows immediately.
    emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
    await flushMicrotasks()
    vi.advanceTimersByTime(500)
    expect(triggerPopup()).toBe(false)

    // Late human click (1,001-4,500ms) while Orca is focused and not agent-led shows immediately.
    electronMocks.focusedWindow = {}
    agentLed = false
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    vi.advanceTimersByTime(2_500)
    expect(triggerPopup()).toBe(false)

    // Late human click while Orca lost focus waits for app activation.
    electronMocks.focusedWindow = null
    agentLed = false
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    vi.advanceTimersByTime(2_500)
    expect(triggerPopup()).toBe(true)

    // Late human click after an agent took over the guest waits for app activation.
    electronMocks.focusedWindow = {}
    agentLed = true
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    vi.advanceTimersByTime(2_500)
    expect(triggerPopup()).toBe(true)

    // Expired human click (>4,500ms) waits for app activation even when focused.
    electronMocks.focusedWindow = {}
    agentLed = false
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    vi.advanceTimersByTime(4_600)
    expect(triggerPopup()).toBe(true)

    // Agent click always waits for app activation.
    electronMocks.focusedWindow = {}
    agentLed = false
    await withAgentInputInjection(guest, async () => {
      emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    })
    vi.advanceTimersByTime(100)
    expect(triggerPopup()).toBe(true)

    dispose()
  })
})

describe('openPopupWithOriginBar lifecycle before show', () => {
  it('attaches views, sets bounds, prepares content, and sets origin title before show, and closes window and children on rejection or throw', () => {
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
    vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
    vi.stubEnv('ORCA_E2E_HEADLESS', '')
    vi.stubEnv('ORCA_E2E_HEADFUL', '')

    const { guest: contentGuest } = createFakeGuest(301)
    Object.assign(contentGuest, {
      mainFrame: {
        url: 'https://accounts.google.com/o/oauth2/auth',
        origin: 'https://accounts.google.com'
      }
    })
    let preparedReturned = false
    let preparedAtShow = false
    electronMocks.onShow = () => {
      preparedAtShow = preparedReturned
    }
    openPopupWithOriginBar(
      { webContents: contentGuest, showWhenAppActive: false },
      'https://accounts.google.com/o/oauth2/auth',
      () => {
        preparedReturned = true
        return true
      }
    )

    const shownWindow = electronMocks.windows.at(-1)
    expect(shownWindow?.isDestroyed()).toBe(false)
    expect(shownWindow?.showSnapshots).toHaveLength(1)
    expect(preparedAtShow).toBe(true)
    const snapshot = shownWindow?.showSnapshots[0]
    expect(snapshot?.title).toBe('https://accounts.google.com')
    expect(snapshot?.childViews).toHaveLength(2)
    expect(snapshot?.childViews[0]?.webContents).toBe(contentGuest)
    expect(snapshot?.childViews[0]?.bounds).toEqual({ x: 0, y: 34, width: 800, height: 600 })
    expect(snapshot?.childViews[1]?.bounds).toEqual({ x: 0, y: 0, width: 800, height: 34 })

    electronMocks.onShow = null
    const { guest: throwingGuest } = createFakeGuest(302)
    expect(() =>
      openPopupWithOriginBar(
        { webContents: throwingGuest, showWhenAppActive: false },
        'https://accounts.google.com/o/oauth2/auth',
        () => {
          throw new Error('prepare failed')
        }
      )
    ).toThrow('prepare failed')
    const throwingWindow = electronMocks.windows.at(-1)
    expect(throwingWindow?.showSnapshots).toHaveLength(0)
    expect(throwingWindow?.isDestroyed()).toBe(true)
    expect(throwingGuest.isDestroyed()).toBe(true)
    expect(throwingWindow?.childViews[1]?.webContents.isDestroyed()).toBe(true)

    const { guest: rejectedGuest } = createFakeGuest(303)
    openPopupWithOriginBar(
      { webContents: rejectedGuest, showWhenAppActive: false },
      'https://accounts.google.com/o/oauth2/auth',
      () => false
    )
    const rejectedWindow = electronMocks.windows.at(-1)
    expect(rejectedWindow?.showSnapshots).toHaveLength(0)
    expect(rejectedWindow?.isDestroyed()).toBe(true)
    expect(rejectedGuest.isDestroyed()).toBe(true)
    expect(rejectedWindow?.childViews[1]?.webContents.isDestroyed()).toBe(true)
  })
})

describe('cross-site frame session pointer input', () => {
  type GuestSender = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ) => Promise<unknown>

  function createFrameRouteGuest(id: number): { guest: WebContents; send: GuestSender } {
    const emitter = new EventEmitter()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only these WebContents members.
    const guest = Object.assign(emitter, {
      id,
      session: {},
      debugger: new EventEmitter(),
      isDestroyed: () => false,
      isOffscreen: () => true,
      getURL: () => 'https://example.com/',
      mainFrame: {
        processId: 1,
        origin: 'https://example.com',
        framesInSubtree: [
          { processId: 1, origin: 'https://example.com', isDestroyed: () => false },
          { processId: 2, origin: 'https://accounts.example', isDestroyed: () => false }
        ]
      }
    }) as unknown as WebContents
    const send: GuestSender = async (method, _params, sessionId) => {
      switch (method) {
        case 'Target.getTargets':
          return { targetInfos: [{ targetId: 'oopif', type: 'iframe', parentFrameId: 'main' }] }
        case 'Page.getFrameTree':
          return { frameTree: { frame: { id: 'main' } } }
        case 'Page.getLayoutMetrics':
          return { cssVisualViewport: { pageX: 0, pageY: 0 } }
        case 'DOM.getNodeForLocation':
          return { backendNodeId: 1 }
        case 'DOM.describeNode':
          return {
            node: sessionId ? { nodeName: 'BUTTON' } : { nodeName: 'IFRAME', frameId: 'oopif' }
          }
        case 'DOM.getBoxModel': {
          const quad = [0, 0, 100, 0, 100, 100, 0, 100]
          return { model: { content: quad, border: quad, width: 100, height: 100 } }
        }
        case 'Target.attachToTarget':
          return { sessionId: 'frame-session' }
        default:
          return {}
      }
    }
    return { guest, send }
  }

  it('counts press and release routed into a cross-site frame as activating input', async () => {
    const { guest, send } = createFrameRouteGuest(91_001)
    const activations: boolean[] = []
    const gesture = trackBrowserGuestInputGesture(guest, {
      onActivatingInput: (byAgent) => activations.push(byAgent),
      isAgentCommandShownHere: () => false
    })
    try {
      await sendOffscreenPagePointerInput(guest, send, {
        type: 'mouseMoved',
        x: 50,
        y: 50,
        button: 'left',
        buttons: 0
      })
      expect(gesture.consume()).toBeNull()

      await sendOffscreenPagePointerInput(guest, send, {
        type: 'mousePressed',
        x: 50,
        y: 50,
        button: 'left',
        buttons: 1
      })
      expect(activations).toEqual([false])
      expect(gesture.consume()).toEqual({
        byAgent: false,
        fromThisDesktop: true,
        systemBrowserChord: false
      })

      await sendOffscreenPagePointerInput(guest, send, {
        type: 'mouseReleased',
        x: 50,
        y: 50,
        button: 'left',
        buttons: 0
      })
      expect(activations).toEqual([false, false])
      expect(gesture.consume()).not.toBeNull()
    } finally {
      gesture.dispose()
    }
  })
})
