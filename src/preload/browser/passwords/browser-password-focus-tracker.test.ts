// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readBrowserPasswordFieldFocused,
  readBrowserPasswordFillResult,
  readBrowserPasswordToken
} from '#shared/browser/passwords/browser-password-guest-payloads'
import {
  BROWSER_PASSWORDS_GUEST_CHANNELS,
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS,
  type BrowserPasswordFillRequest,
  type BrowserPasswordFillResult,
  type BrowserPasswordGuestFieldFocused
} from '#shared/browser/passwords/browser-passwords-types'
import { installBrowserPasswordDetector } from './browser-password-detector'
import { dispatchTrusted, isElementHidden } from './browser-password-login-flow.test-support'

type BlurredEvent = { fieldToken: string; reason?: string }

describe('browser password focus tracker', () => {
  let focusedEvents: BrowserPasswordGuestFieldFocused[] = []
  let blurredEvents: BlurredEvent[] = []
  let fillResults: BrowserPasswordFillResult[] = []
  let triggerFill: (payload: BrowserPasswordFillRequest) => void = () => {}
  let topmostAtPoint: (x: number, y: number) => Element | null = () => null

  const fireFocus = (target: EventTarget, type: 'focusin' | 'focusout'): void =>
    dispatchTrusted(target, new Event(type, { bubbles: true, composed: true }))

  const fireClick = (target: EventTarget): void =>
    dispatchTrusted(target, new MouseEvent('click', { bubbles: true, composed: true }))

  const focusField = (input: HTMLInputElement): string => {
    focusedEvents.length = 0
    fireFocus(input, 'focusin')
    const focused = focusedEvents[0]
    if (!focused) {
      throw new Error(`Expected fieldFocused for #${input.id}`)
    }
    return focused.fieldToken
  }

  const renderPage = () => {
    document.body.innerHTML = `
      <form id="login">
        <input id="user" type="email" autocomplete="username">
        <input id="pw" type="password" autocomplete="current-password">
      </form>
      <input id="search" type="search">
      <button id="btn" type="button">Go</button>
      <div id="blank">Blank</div>
      <form id="signup">
        <input id="signup-email" type="email">
        <input id="signup-pw" type="password" autocomplete="new-password">
      </form>
    `
    return {
      user: document.querySelector<HTMLInputElement>('#user')!,
      pw: document.querySelector<HTMLInputElement>('#pw')!,
      search: document.querySelector<HTMLInputElement>('#search')!,
      btn: document.querySelector<HTMLButtonElement>('#btn')!,
      blank: document.querySelector<HTMLDivElement>('#blank')!,
      signupEmail: document.querySelector<HTMLInputElement>('#signup-email')!
    }
  }

  beforeAll(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const hidden = !this.isConnected || isElementHidden(this)
      return new DOMRect(0, this.id === 'pw' ? 40 : 0, hidden ? 0 : 200, hidden ? 0 : 32)
    })
    vi.spyOn(document, 'elementFromPoint').mockImplementation((x, y) => topmostAtPoint(x, y))
    const listeners = new Map<string, ((payload: unknown) => void)[]>()
    installBrowserPasswordDetector({
      send: (channel, payload) => {
        if (channel === BROWSER_PASSWORDS_GUEST_CHANNELS.fieldFocused) {
          const focused = readBrowserPasswordFieldFocused(payload)
          if (focused) {
            focusedEvents.push(focused)
          }
          return
        }
        if (channel === BROWSER_PASSWORDS_GUEST_CHANNELS.fieldBlurred) {
          const fieldToken = readBrowserPasswordToken(payload, 'fieldToken')
          if (fieldToken) {
            const reason = readBrowserPasswordToken(payload, 'reason')
            blurredEvents.push(reason ? { fieldToken, reason } : { fieldToken })
          }
          return
        }
        if (channel === BROWSER_PASSWORDS_GUEST_CHANNELS.fillResult) {
          const result = readBrowserPasswordFillResult(payload)
          if (result) {
            fillResults.push(result)
          }
        }
      },
      on: (channel, listener) =>
        void listeners.set(channel, [...(listeners.get(channel) ?? []), listener])
    })
    triggerFill = (payload) => {
      for (const listener of listeners.get(BROWSER_PASSWORDS_TO_GUEST_CHANNELS.fill) ?? []) {
        listener(payload)
      }
    }
    for (const listener of listeners.get(BROWSER_PASSWORDS_TO_GUEST_CHANNELS.enable) ?? []) {
      listener({ reportPageForms: false })
    }
    await vi.advanceTimersByTimeAsync(1000)
  })

  afterAll(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    document.body.innerHTML = ''
    focusedEvents = []
    blurredEvents = []
    fillResults = []
    topmostAtPoint = () => null
  })

  afterEach(async () => {
    fireFocus(document.body, 'focusin')
    document.body.innerHTML = ''
    await vi.advanceTimersByTimeAsync(1000)
  })

  it('clears on non-credential or signup focus after picker focus transfer', () => {
    const { user, search, btn, signupEmail } = renderPage()

    for (const next of [search, btn, signupEmail]) {
      blurredEvents.length = 0
      const token = focusField(user)
      fireFocus(user, 'focusout')
      expect(blurredEvents).toEqual([{ fieldToken: token, reason: 'focusout' }])

      blurredEvents.length = 0
      fireFocus(next, 'focusin')
      expect(blurredEvents).toEqual([{ fieldToken: token }])

      blurredEvents.length = 0
      window.dispatchEvent(new Event('scroll'))
      expect(blurredEvents).toEqual([])
    }
  })

  it('clears on outside click when blurred or detached, not while focused', () => {
    const { user, btn, blank } = renderPage()

    const token = focusField(user)
    fireFocus(user, 'focusout')
    blurredEvents.length = 0
    blank.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
    expect(blurredEvents).toEqual([])
    fireClick(blank)
    expect(blurredEvents).toEqual([{ fieldToken: token }])

    // Re-focusing the login input on mousedown resets focusedAt before click fires.
    focusField(user)
    fireFocus(user, 'focusout')
    blurredEvents.length = 0
    fireFocus(user, 'focusin')
    fireClick(user)
    expect(blurredEvents).toEqual([])

    // Clicking a mousedown-preventDefault control while focused keeps the picker open.
    blurredEvents.length = 0
    fireClick(btn)
    expect(blurredEvents).toEqual([])

    // Detaching a focused login input fires no focusout; a trusted page click still clears it.
    user.remove()
    blurredEvents.length = 0
    fireClick(blank)
    expect(blurredEvents).toEqual([{ fieldToken: token }])
  })

  it('fills from the picker and reopens only when the filled field is clicked', () => {
    const { user, pw } = renderPage()
    const token = focusField(user)
    fireFocus(user, 'focusout')

    topmostAtPoint = (_x, y) => (y < 36 ? user : pw)
    const hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    try {
      focusedEvents.length = 0
      blurredEvents.length = 0
      fillResults.length = 0

      triggerFill({
        requestId: 'fill-1',
        fieldToken: token,
        username: 'alice@example.com',
        password: 'secret'
      })

      expect(fillResults).toEqual([{ requestId: 'fill-1', ok: true }])
      expect(user.value).toBe('alice@example.com')
      expect(pw.value).toBe('secret')
      expect(blurredEvents).toEqual([{ fieldToken: token }])
      expect(focusedEvents).toEqual([])

      // Returning focus to the filled field keeps the picker closed; clicking reopens it.
      blurredEvents.length = 0
      fireFocus(pw, 'focusin')
      expect(focusedEvents).toEqual([])

      fireClick(pw)
      expect(focusedEvents.map((event) => event.role)).toEqual(['password'])
      expect(blurredEvents).toEqual([])
    } finally {
      hasFocusSpy.mockRestore()
    }
  })
})
