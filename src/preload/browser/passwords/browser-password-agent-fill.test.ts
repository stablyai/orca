// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isBrowserPasswordAgentFillRequest,
  pageShowsLoginChallenge
} from './browser-password-agent-fill'

describe('pageShowsLoginChallenge', () => {
  beforeEach(() => {
    // happy-dom lays nothing out; give every element a box so it counts as rendered.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    )
  })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('is false on a plain sign-in form', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass"><button>Sign in</button></form>'
    expect(pageShowsLoginChallenge(document)).toBe(false)
  })

  it.each([
    [
      'a password field named passcode',
      '<form><input name="user"><input type="password" name="passcode"></form>'
    ],
    [
      'a password form beside a passkey option',
      '<form><input name="user"><input type="password" name="pass"><button>Sign in</button></form><button>Sign in with a passkey</button>'
    ]
  ])('is false for %s', (_label, html) => {
    document.body.innerHTML = html
    expect(pageShowsLoginChallenge(document)).toBe(false)
  })

  it.each([
    ['one-time-code field', '<input autocomplete="one-time-code">'],
    ['one-time-code password field', '<input type="password" autocomplete="one-time-code">'],
    ['otp field', '<input name="otp">'],
    ['captcha widget', '<div class="cf-turnstile"></div>'],
    ['passkey text', '<p>Use your passkey to continue</p>'],
    ['new device text', '<p>We noticed a sign-in from a new device</p>'],
    ['sms code text', '<p>We sent you a code. Enter the code below.</p>']
  ])('is true for a %s', (_label, html) => {
    document.body.innerHTML = html
    expect(pageShowsLoginChallenge(document)).toBe(true)
  })
})

describe('isBrowserPasswordAgentFillRequest', () => {
  it('checks the shape', () => {
    expect(
      isBrowserPasswordAgentFillRequest({
        requestId: 'r',
        username: null,
        password: 'x',
        submit: false
      })
    ).toBe(true)
    expect(isBrowserPasswordAgentFillRequest({ requestId: 'r', password: 'x' })).toBe(false)
    expect(isBrowserPasswordAgentFillRequest(null)).toBe(false)
  })
})
