// @vitest-environment happy-dom
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_PASSWORDS_GUEST_CHANNELS } from '#shared/browser/passwords/browser-passwords-types'
import { createBrowserPasswordFocusTracker } from './browser-password-focus-tracker'
import { createBrowserPasswordFormScanner } from './browser-password-form-scan'
import { isElementHidden } from './browser-password-login-flow.test-support'

describe('createBrowserPasswordFocusTracker', () => {
  beforeAll(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const hidden = !this.isConnected || isElementHidden(this)
      return new DOMRect(0, 0, hidden ? 0 : 200, hidden ? 0 : 32)
    })
  })

  afterAll(() => {
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('sends an unconditional fieldBlurred when focus or a click moves off a blurred login field', () => {
    document.body.innerHTML = `
      <form id="login">
        <label id="lbl" for="user"><span>Email</span></label>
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
    const user = document.querySelector<HTMLInputElement>('#user')!
    const label = document.querySelector<HTMLLabelElement>('#lbl')!
    const labelSpan = label.querySelector('span')!
    const search = document.querySelector<HTMLInputElement>('#search')!
    const btn = document.querySelector<HTMLButtonElement>('#btn')!
    const blank = document.querySelector<HTMLDivElement>('#blank')!
    const signupEmail = document.querySelector<HTMLInputElement>('#signup-email')!

    const blurred: unknown[] = []
    const focus = createBrowserPasswordFocusTracker({
      port: {
        send: (channel, payload) => {
          if (channel === BROWSER_PASSWORDS_GUEST_CHANNELS.fieldBlurred) {
            blurred.push(payload)
          }
        },
        on: () => {}
      },
      scanner: createBrowserPasswordFormScanner((input) => input.value),
      tokenFor: (input) => `tok:${input.id}`,
      isMuted: () => false
    })

    const fire = (type: 'focusin' | 'focusout' | 'click', path: EventTarget[]): void => {
      const event = type === 'click' ? new MouseEvent(type) : new FocusEvent(type)
      Object.defineProperty(event, 'isTrusted', { value: true })
      Object.defineProperty(event, 'composedPath', { value: () => [...path, document.body] })
      if (type === 'focusin') {
        focus.onFocusIn(event)
      } else if (type === 'focusout') {
        focus.onFocusOut(event)
      } else {
        focus.onClick(event)
      }
    }

    for (const next of [search, btn, signupEmail]) {
      blurred.length = 0
      fire('focusin', [user])
      fire('focusout', [user])
      expect(blurred).toEqual([{ fieldToken: 'tok:user', reason: 'focusout' }])
      blurred.length = 0
      fire('focusin', [next])
      expect(blurred).toEqual([{ fieldToken: 'tok:user' }])
    }

    blurred.length = 0
    fire('focusin', [user])
    fire('focusout', [user])
    blurred.length = 0
    fire('click', [labelSpan, label])
    expect(blurred).toEqual([])
    fire('click', [blank])
    expect(blurred).toEqual([{ fieldToken: 'tok:user' }])

    // Clicking a preventDefault control while the login input is still focused keeps the picker open.
    blurred.length = 0
    fire('focusin', [user])
    fire('click', [btn])
    expect(blurred).toEqual([])
  })
})
