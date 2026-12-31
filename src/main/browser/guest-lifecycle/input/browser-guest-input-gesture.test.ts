import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted((): { focusedWindow: unknown; windowEvents: string[] } => ({
  focusedWindow: null,
  windowEvents: []
}))

vi.mock('electron', async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')
  class FakeBaseWindow extends NodeEventEmitter {
    static getFocusedWindow = () => electronMocks.focusedWindow
    private destroyed = false
    readonly contentView = Object.assign(new NodeEventEmitter(), {
      addChildView: () => {
        electronMocks.windowEvents.push('addChildView')
      }
    })
    getBounds = () => ({ x: 0, y: 0, width: 800, height: 634 })
    getContentBounds = () => ({ x: 0, y: 0, width: 800, height: 634 })
    setPosition = () => {}
    setTitle = () => {
      electronMocks.windowEvents.push('setTitle')
    }
    show = () => {
      electronMocks.windowEvents.push('show')
    }
    showInactive = () => {
      electronMocks.windowEvents.push('showInactive')
    }
    moveTop = () => {}
    isDestroyed = () => this.destroyed
    close = () => {
      this.destroyed = true
      this.emit('closed')
    }
  }
  class FakeWebContentsView {
    readonly webContents: WebContents
    constructor(options?: { webContents?: WebContents }) {
      if (options?.webContents) {
        this.webContents = options.webContents
      } else {
        const wc = Object.assign(new NodeEventEmitter(), {
          id: 999,
          isDestroyed: () => false,
          close: () => {},
          loadURL: async () => {},
          executeJavaScript: async () => {},
          getURL: () => 'about:blank'
        })
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the origin-bar WebContents subset used by openPopupWithOriginBar.
        this.webContents = wc as unknown as WebContents
      }
    }
    setBounds = () => {
      electronMocks.windowEvents.push('setBounds')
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
import { withAgentInputInjection } from '../../cdp/input/agent-input-injection'
import {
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
  electronMocks.windowEvents = []
})

function createFakeGuest(id = 42): { guest: WebContents; emitter: EventEmitter } {
  const emitter = new EventEmitter()
  const fake: unknown = Object.assign(emitter, {
    id,
    session: {},
    isDestroyed: () => false,
    setIgnoreMenuShortcuts: () => {},
    getURL: () => 'https://accounts.google.com/o/oauth2/auth',
    setWindowOpenHandler: () => {},
    stop: () => {},
    close: () => {},
    loadURL: async () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the WebContents subset read by trackBrowserGuestInputGesture, BrowserGuestPopups, openPopupWithOriginBar, and withAgentInputInjection.
  return { guest: fake as WebContents, emitter }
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
  it('tracks OOPIF keyDown, ignores keyUp and auto-repeat start updates, and marks agent keys', async () => {
    let clock = 1_000
    const { guest, emitter } = createFakeGuest(101)
    const gesture = trackBrowserGuestInputGesture(guest, { now: () => clock })

    emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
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
    expect(gesture.consume()).toBeNull()

    clock = 1_500
    emitter.emit('before-input-event', {}, { type: 'keyDown', key: ' ', isAutoRepeat: true })
    expect(getLastDesktopUserInputStartedAt(guest)).toBe(1_000)
    expect(getLastBrowserGuestInputInSession(guest.session)?.startedAt).toBe(1_000)
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })

    const { guest: repeatOnlyGuest, emitter: repeatOnlyEmitter } = createFakeGuest(102)
    const repeatOnlyGesture = trackBrowserGuestInputGesture(repeatOnlyGuest, { now: () => clock })
    repeatOnlyEmitter.emit(
      'before-input-event',
      {},
      { type: 'keyDown', key: ' ', isAutoRepeat: true }
    )
    expect(getLastDesktopUserInputStartedAt(repeatOnlyGuest)).toBeNull()
    repeatOnlyGesture.dispose()

    clock = 2_000
    await withAgentInputInjection(guest, async () => {
      emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
    })
    expect(gesture.consume()).toEqual({
      byAgent: true,
      fromThisDesktop: false,
      systemBrowserChord: false
    })

    gesture.dispose()
    emitter.emit('before-input-event', {}, { type: 'keyDown', key: 'Enter', isAutoRepeat: false })
    expect(gesture.consume()).toBeNull()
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

describe('openPopupWithOriginBar show ordering', () => {
  it('calls window.show() only after child views, prepareContent, and renderOrigin, and never if prepareContent throws', () => {
    vi.stubEnv('ORCA_BACKGROUND_LAUNCH', '')
    vi.stubEnv('ORCA_ORCAD_SIDECAR', '')
    vi.stubEnv('ORCA_E2E_HEADLESS', '')
    vi.stubEnv('ORCA_E2E_HEADFUL', '')

    const { guest: contentGuest } = createFakeGuest(301)
    electronMocks.windowEvents = []
    openPopupWithOriginBar(
      { webContents: contentGuest, showWhenAppActive: false },
      'https://accounts.google.com/o/oauth2/auth',
      () => {
        electronMocks.windowEvents.push('prepareContent')
        return true
      }
    )

    const showIndex = electronMocks.windowEvents.indexOf('show')
    expect(showIndex).toBeGreaterThan(-1)
    expect(showIndex).toBeGreaterThan(electronMocks.windowEvents.lastIndexOf('addChildView'))
    expect(showIndex).toBeGreaterThan(electronMocks.windowEvents.lastIndexOf('setBounds'))
    expect(showIndex).toBeGreaterThan(electronMocks.windowEvents.indexOf('prepareContent'))
    expect(showIndex).toBeGreaterThan(electronMocks.windowEvents.indexOf('setTitle'))

    const { guest: throwingGuest } = createFakeGuest(302)
    electronMocks.windowEvents = []
    expect(() =>
      openPopupWithOriginBar(
        { webContents: throwingGuest, showWhenAppActive: false },
        'https://accounts.google.com/o/oauth2/auth',
        () => {
          throw new Error('prepare failed')
        }
      )
    ).toThrow('prepare failed')
    expect(electronMocks.windowEvents).not.toContain('show')

    const { guest: rejectedGuest } = createFakeGuest(303)
    electronMocks.windowEvents = []
    openPopupWithOriginBar(
      { webContents: rejectedGuest, showWhenAppActive: false },
      'https://accounts.google.com/o/oauth2/auth',
      () => false
    )
    expect(electronMocks.windowEvents).not.toContain('show')
  })
})
