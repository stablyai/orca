import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it } from 'vitest'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-link-chord-click'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { withAgentInputInjection } from '../../cdp/input/agent-input-injection'
import {
  BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS,
  forgetBrowserGuestInputGestures,
  isSystemBrowserLinkChord,
  trackBrowserGuestInputGesture
} from './browser-guest-input-gesture'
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
  it('requires empty features, matching frameName/target, and non-POST requests', () => {
    const { guest, emitter } = createFakeGuest()
    const gesture = trackBrowserGuestInputGesture(guest, { now: () => 1_000 })
    const url = 'https://auth.example.com/authorize'
    const check = (
      report: Record<string, unknown>,
      req: { frameName?: string; features?: string; postBody?: unknown } = {}
    ) => {
      emitter.emit('ipc-message', {}, BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, report)
      return gesture.consumeNoOpenerNavigation({ url, ...req })
    }
    const blank = { kind: 'link', url, target: '_blank', suppressReferrer: true }
    const named = { kind: 'link', url, target: 'help', suppressReferrer: false }
    const form = { kind: 'form', url, target: '_blank', suppressReferrer: false }
    expect(check(blank, { frameName: 'oauth', features: 'width=500' })).toBeNull()
    expect(check(blank, { frameName: 'oauth' })).toBeNull()
    expect(check(blank, { features: 'width=500' })).toBeNull()
    expect(check(blank, { frameName: '' })).toEqual({ suppressReferrer: true })
    expect(check(blank, { frameName: '_blank' })).toEqual({ suppressReferrer: true })
    expect(check(named, { frameName: '' })).toBeNull()
    expect(check(named, { frameName: 'help' })).toEqual({ suppressReferrer: false })
    expect(check(form, { postBody: { data: [] } })).toBeNull()
    expect(check({ ...blank, target: '  ' })).toBeNull()
    emitter.emit('ipc-message', {}, BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, blank)
    emitter.emit('ipc-message', {}, BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL, null)
    expect(gesture.consumeNoOpenerNavigation({ url, frameName: '' })).toBeNull()
    gesture.dispose()
  })
})
