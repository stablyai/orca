import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, onTestFinished } from 'vitest'
import { withAgentInputInjection } from '../../cdp/input/agent-input-injection'
import { setBotRowsShortcutAvailable } from './shortcuts/browser-guest-bot-rows-shortcut'
import { setupGuestShortcutForwarding } from './shortcuts/browser-guest-shortcut-forwarding'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import { trackBrowserGuestInputGesture } from './browser-guest-input-gesture'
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

function botRowsGuest(bindings: string[]) {
  const { guest, emitter } = createFakeGuest()
  let channel: string | undefined
  const renderer = Object.assign(createFakeGuest().guest, {
    mainFrame: {},
    send: (name: string) => {
      channel = name
    }
  })
  onTestFinished(
    setupGuestShortcutForwarding({
      guest,
      browserTabId: 'page',
      resolveRenderer: () => renderer,
      getKeybindings: () => ({ 'sidebar.bots.toggleAllRows': bindings })
    })
  )
  return {
    guest,
    available: (value: boolean) => setBotRowsShortcutAvailable(renderer.mainFrame, value),
    blur: () => emitter.emit('blur'),
    press(input: Partial<Electron.Input> & { altGraph?: boolean } = {}) {
      channel = undefined
      const event = new Event('before-input-event', { cancelable: true })
      emitter.emit('before-input-event', event, {
        type: 'keyDown',
        key: 'F8',
        code: 'F8',
        control: true,
        ...input
      })
      return event.defaultPrevented ? (channel ?? 'suppressed') : 'page'
    }
  }
}

it('keeps a held bot shortcut with its initial owner as the button disappears or returns', () => {
  const { available, press, blur } = botRowsGuest(['Ctrl+F8'])
  const repeat = { isAutoRepeat: true }
  available(true)
  expect(press()).toBe('ui:browserPageTabShortcut')
  available(false)
  expect(press(repeat)).toBe('suppressed')
  press({ type: 'keyUp' })
  expect(press(repeat)).toBe('page')
  expect(press()).toBe('page')
  available(true)
  expect(press(repeat)).toBe('page')
  press({ type: 'keyUp' })
  expect(press()).toBe('ui:browserPageTabShortcut')
  blur()
  expect(press(repeat)).toBe('page')
})

it('keeps claimed repeats and releases working during agent input', async () => {
  const { guest, available, press, blur } = botRowsGuest(['Ctrl+F8'])
  const repeat = { isAutoRepeat: true }
  available(true)
  expect(press()).toBe('ui:browserPageTabShortcut')
  await withAgentInputInjection(guest, async () => {
    expect(press(repeat)).toBe('suppressed')
    expect(press({ type: 'keyUp' })).toBe('page')
    expect(press(repeat)).toBe('page')
    expect(press()).toBe('page')
  })
  expect(press()).toBe('ui:browserPageTabShortcut')
  await withAgentInputInjection(guest, async () => {
    blur()
    expect(press(repeat)).toBe('page')
  })
})

it('forwards Ctrl+Alt+F8 while leaving printable AltGr input and composition with the guest', () => {
  const platform = process.platform
  onTestFinished(() => {
    Object.defineProperty(process, 'platform', { value: platform })
  })
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const { available, press } = botRowsGuest(['Ctrl+Alt+F8', 'Ctrl+Alt+2', 'Ctrl+Alt+Semicolon'])
  available(true)
  expect(press({ alt: true })).toBe('ui:browserPageTabShortcut')
  expect(press({ alt: true, key: '2', code: 'Digit2' })).toBe('page')
  expect(press({ alt: true, key: ';', code: 'Semicolon' })).toBe('page')
  expect(press({ alt: true, altGraph: true })).toBe('page')
  expect(press({ alt: true, isComposing: true })).toBe('page')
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
