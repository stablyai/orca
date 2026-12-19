import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-link-chord-click'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { withAgentInputInjection } from '../../cdp/input/agent-input-injection'
import { sendOffscreenPagePointerInput } from '../../cdp/input/offscreen-frame-pointer-route'
import {
  BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS,
  forgetBrowserGuestInputGestures,
  isSystemBrowserLinkChord,
  trackBrowserGuestInputGesture
} from './browser-guest-input-gesture'
import {
  buildManagedGuestChildPopupResponse,
  resolveGuestNoOpenerPopup
} from '../popups/browser-guest-noopener-popup'
import { isSystemBrowserChordPopupRequest } from '../popups/browser-popup-new-tab-intent'

function createFakeGuest(): { guest: WebContents; emitter: EventEmitter } {
  const emitter = new EventEmitter()
  const fake: unknown = Object.assign(emitter, {
    id: 42,
    session: {},
    isDestroyed: () => false,
    setIgnoreMenuShortcuts: () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the WebContents subset read by trackBrowserGuestInputGesture and withAgentInputInjection.
  return { guest: fake as WebContents, emitter }
}

const currentPlatformChord =
  process.platform === 'darwin'
    ? { shiftKey: true, metaKey: true, ctrlKey: false, altKey: false }
    : { shiftKey: true, metaKey: false, ctrlKey: true, altKey: false }

describe('isSystemBrowserLinkChord', () => {
  it('matches only Shift+Cmd on macOS and Shift+Ctrl off macOS', () => {
    const macChord = { shiftKey: true, metaKey: true, ctrlKey: false, altKey: false }
    const otherChord = { shiftKey: true, metaKey: false, ctrlKey: true, altKey: false }

    expect(isSystemBrowserLinkChord(macChord, 'darwin')).toBe(true)
    expect(isSystemBrowserLinkChord(otherChord, 'darwin')).toBe(false)
    expect(isSystemBrowserLinkChord(otherChord, 'linux')).toBe(true)
    expect(isSystemBrowserLinkChord(otherChord, 'win32')).toBe(true)
    expect(isSystemBrowserLinkChord(macChord, 'linux')).toBe(false)
    expect(isSystemBrowserLinkChord(macChord, 'win32')).toBe(false)
  })

  it('rejects missing shift, extra modifiers, and inherited properties', () => {
    expect(
      isSystemBrowserLinkChord(
        { shiftKey: false, metaKey: true, ctrlKey: false, altKey: false },
        'darwin'
      )
    ).toBe(false)
    expect(
      isSystemBrowserLinkChord(
        { shiftKey: true, metaKey: true, ctrlKey: true, altKey: false },
        'darwin'
      )
    ).toBe(false)
    expect(
      isSystemBrowserLinkChord(
        { shiftKey: true, metaKey: true, ctrlKey: false, altKey: true },
        'darwin'
      )
    ).toBe(false)
    const inherited = Object.create({
      shiftKey: true,
      metaKey: true,
      ctrlKey: true,
      altKey: false
    })
    expect(isSystemBrowserLinkChord(inherited, 'darwin')).toBe(false)
    expect(isSystemBrowserLinkChord(inherited, 'linux')).toBe(false)
    expect(isSystemBrowserLinkChord(null, 'darwin')).toBe(false)
  })
})

describe('trackBrowserGuestInputGesture systemBrowserChord boundary', () => {
  it('arms once for a desktop mouse click followed by a chord report and clears on next input', () => {
    const { guest, emitter } = createFakeGuest()
    let clock = 1_000
    const gesture = trackBrowserGuestInputGesture(guest, { now: () => clock })

    emitter.emit('before-mouse-event', {}, { type: 'mouseUp' })
    emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, currentPlatformChord)

    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: true
    })
    expect(gesture.consume()).toBeNull()

    // A later plain input must clear any armed chord.
    clock += 10
    emitter.emit('before-mouse-event', {}, { type: 'mouseUp' })
    emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, currentPlatformChord)
    clock += 10
    emitter.emit('before-mouse-event', {}, { type: 'mouseDown' })
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })

    gesture.dispose()
  })

  it('ignores chord reports without a fresh desktop mouse click', async () => {
    const { guest, emitter } = createFakeGuest()
    let clock = 1_000
    const gesture = trackBrowserGuestInputGesture(guest, { now: () => clock })

    // Unobserved IPC cannot synthesize a gesture.
    emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, currentPlatformChord)
    expect(gesture.consume()).toBeNull()

    // Keyboard activation cannot be upgraded into a mouse chord click.
    emitter.emit('input-event', {}, { type: 'keyDown' })
    emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, currentPlatformChord)
    expect(gesture.consume()).toEqual({
      byAgent: false,
      fromThisDesktop: true,
      systemBrowserChord: false
    })

    // Expired mouse click cannot be upgraded.
    emitter.emit('before-mouse-event', {}, { type: 'mouseUp' })
    clock += BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS + 1
    emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, currentPlatformChord)
    expect(gesture.consume()).toBeNull()

    // DOM-invalidated click cannot be upgraded.
    emitter.emit('before-mouse-event', {}, { type: 'mouseUp' })
    forgetBrowserGuestInputGestures(guest)
    emitter.emit('ipc-message', {}, BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL, currentPlatformChord)
    expect(gesture.consume()).toBeNull()

    // Agent-injected click cannot arm systemBrowserChord.
    await withAgentInputInjection(
      guest,
      async () => {
        emitter.emit('before-mouse-event', {}, { type: 'mouseUp' })
        emitter.emit(
          'ipc-message',
          {},
          BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL,
          currentPlatformChord
        )
      },
      { keyboard: false }
    )
    expect(gesture.consume()).toEqual({
      byAgent: true,
      fromThisDesktop: false,
      systemBrowserChord: false
    })

    gesture.dispose()
  })
})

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

describe('cross-site frame session pointer input', () => {
  function createFrameRouteGuest(id: number): { guest: WebContents; send: GuestSender } {
    const emitter = new EventEmitter()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route reads only these WebContents members.
    const guest = Object.assign(emitter, {
      id,
      session: {},
      isDestroyed: () => false,
      isOffscreen: () => true,
      getURL: () => 'https://example.com/',
      mainFrame: {
        processId: 1,
        origin: 'https://example.com',
        framesInSubtree: [
          { processId: 1, origin: 'https://example.com' },
          { processId: 2, origin: 'https://accounts.example' }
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

  type GuestSender = (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ) => Promise<unknown>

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
