// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyBrowserPasswordAgentFill,
  isBrowserPasswordAgentFillRequest,
  pageShowsLoginChallenge,
  pickAgentLoginForm
} from './browser-password-agent-fill'
import { isDisabledControl } from './browser-password-agent-submit'
import { createBrowserPasswordFormScanner } from './browser-password-form-scan'

const LOGIN_FORM =
  '<form><input name="user"><input type="password" name="pass"><button>Sign in</button></form>'
const RECAPTCHA_V3_BADGE =
  '<div class="grecaptcha-badge" data-style="bottomright"><div class="grecaptcha-logo">' +
  '<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=test-site-key&hl=en&v=test&size=invisible&cb=test"></iframe>' +
  '</div><div class="grecaptcha-error"></div>' +
  '<textarea id="g-recaptcha-response" name="g-recaptcha-response" class="g-recaptcha-response"></textarea></div>'
const RECAPTCHA_DISCLOSURE =
  '<p>This site is protected by reCAPTCHA and the Google <a href="https://policies.google.com/privacy">Privacy Policy</a> and <a href="https://policies.google.com/terms">Terms of Service</a> apply.</p>'
const TWO_FACTOR_HELP_LINK =
  '<a href="https://example.test/help/two-factor">Having trouble with two-factor authentication?</a>'

/** happy-dom lays nothing out: give each element its own row, and hit-test by row. */
function layOutRows(): void {
  const rows = (): Element[] => Array.from(document.querySelectorAll('*'))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return new DOMRect(0, rows().indexOf(this) * 30, 100, 20)
  })
  vi.spyOn(document, 'elementFromPoint').mockImplementation(
    (_x, y) => rows()[Math.floor(y / 30)] ?? null
  )
}

function agentFill(submit: boolean) {
  const scanner = createBrowserPasswordFormScanner((input) => input.value)
  scanner.notePasswordInputs(document.querySelectorAll('input'))
  const reportSubmitted = vi.fn((_form: unknown, runSubmit: () => void) => runSubmit())
  const clicked: string[] = []
  /** One entry per submit event: the submitter's id, or '' for a submit with no submitter. */
  const submitters: string[] = []
  const { signal } = listeners
  document.addEventListener(
    'click',
    (event) => clicked.push(event.target instanceof HTMLElement ? event.target.id : ''),
    { signal }
  )
  document.addEventListener(
    'submit',
    (event) => {
      // happy-dom names the form itself when there is no submitter; a browser gives null.
      const submitter = 'submitter' in event ? event.submitter : null
      const button = submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement
      submitters.push(button ? submitter.id : '')
      event.preventDefault()
    },
    { signal }
  )
  return {
    scanner,
    reportSubmitted,
    clicked,
    submitters,
    run: () =>
      applyBrowserPasswordAgentFill(
        { requestId: 'r1', username: 'ada@example.test', password: 'made-up-pass', submit },
        { scanner, recordFilledValue: () => {}, reportSubmitted }
      )
  }
}

let listeners = new AbortController()

afterEach(() => {
  listeners.abort()
  listeners = new AbortController()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('pageShowsLoginChallenge', () => {
  beforeEach(() => {
    // happy-dom never loads a frame's page and logs each one it skips; the frames' src is all we read.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    // happy-dom lays nothing out; give every element a box so it counts as rendered.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    )
  })

  it('is false on a plain sign-in form', () => {
    document.body.innerHTML = LOGIN_FORM
    expect(pageShowsLoginChallenge(document)).toBe(false)
  })

  it.each([
    [
      'a password field named passcode',
      '<form><input name="user"><input type="password" name="passcode"></form>'
    ],
    [
      'a password form beside a passkey option',
      `${LOGIN_FORM}<button>Sign in with a passkey</button>`
    ],
    ['a sign-in form with the reCAPTCHA v3 badge', `${LOGIN_FORM}${RECAPTCHA_V3_BADGE}`],
    [
      'a sign-in form whose button runs an invisible reCAPTCHA',
      '<form><input name="user"><input type="password" name="pass"><button class="g-recaptcha" data-sitekey="test-site-key" data-callback="onSubmit" data-action="submit">Sign in</button></form>'
    ],
    [
      'an invisible reCAPTCHA widget',
      `${LOGIN_FORM}<div class="g-recaptcha" data-sitekey="test-site-key" data-size="invisible"></div>`
    ],
    ['a sign-in form with the reCAPTCHA disclosure', `${LOGIN_FORM}${RECAPTCHA_DISCLOSURE}`],
    ['a sign-in form with a two-factor help link', `${LOGIN_FORM}${TWO_FACTOR_HELP_LINK}`],
    [
      'a username step with the disclosure and a two-factor help link',
      `<form><input name="email" autocomplete="username"><button>Next</button></form>${RECAPTCHA_DISCLOSURE}${TWO_FACTOR_HELP_LINK}`
    ],
    [
      'Google asking for the password again',
      `<h1>Verify it's you</h1><p>To continue, first verify it's you</p>${LOGIN_FORM}`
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
    [
      'reCAPTCHA checkbox',
      '<div class="g-recaptcha" data-sitekey="test-site-key"><iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=test-site-key&hl=en&v=test&size=normal&cb=test"></iframe></div>'
    ],
    [
      'reCAPTCHA checkbox frame beside a sign-in form',
      `${LOGIN_FORM}<iframe title="reCAPTCHA" src="https://www.google.com/recaptcha/api2/anchor?ar=1&k=test-site-key&size=normal"></iframe>`
    ],
    [
      'image CAPTCHA field in a sign-in form',
      '<form><input name="user"><input type="password" name="pass"><img alt="code"><input name="captcha_answer"><button>Sign in</button></form>'
    ],
    ['passkey text', '<p>Use your passkey to continue</p>'],
    ['new device text', '<p>We noticed a sign-in from a new device</p>'],
    ['sms code text', '<p>We sent you a code. Enter the code below.</p>'],
    [
      'two-factor page',
      '<h1>Two-factor authentication</h1><form><input name="code" inputmode="numeric"><button>Verify</button></form>'
    ],
    ['CAPTCHA request', '<p>Please complete the CAPTCHA to continue.</p>'],
    [
      'code request beside a hidden help link with the same words',
      '<h1>Enter the code</h1><a href="/help" style="display:none">Enter the code</a>'
    ],
    [
      'code request beside a link whose words are part of it',
      '<p>Enter the code</p><a href="/help">the code</a>'
    ]
  ])('is true for a %s', (_label, html) => {
    document.body.innerHTML = html
    expect(pageShowsLoginChallenge(document)).toBe(true)
  })

  it('sees a code field or CAPTCHA frame inside an open shadow root', () => {
    document.body.innerHTML = '<verify-box></verify-box>'
    const box = document.querySelector('verify-box')
    box
      ?.attachShadow({ mode: 'open' })
      .append(Object.assign(document.createElement('input'), { name: 'otp' }))
    expect(pageShowsLoginChallenge(document)).toBe(true)

    document.body.innerHTML = `${LOGIN_FORM}<captcha-box></captcha-box>`
    const frame = document.createElement('iframe')
    frame.src = 'https://newassets.hcaptcha.com/captcha/v1/test/static/hcaptcha.html#frame=checkbox'
    document.querySelector('captcha-box')?.attachShadow({ mode: 'open' }).append(frame)
    expect(pageShowsLoginChallenge(document)).toBe(true)
  })

  it('keeps a password field shown as plain text a password, not a code field', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="text" name="passcode" id="pass"></form>'
    const pass = document.querySelector<HTMLInputElement>('#pass')
    expect(pageShowsLoginChallenge(document, new Set(pass ? [pass] : []))).toBe(false)
    document.body.innerHTML =
      '<form><input name="user"><input type="text" name="passcode" autocomplete="current-password"></form>'
    expect(pageShowsLoginChallenge(document)).toBe(false)
  })
})

describe('pickAgentLoginForm', () => {
  it('skips a read-only or disabled sign-in form for the one the user can type in', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 100, 20)
    )
    document.body.innerHTML =
      '<form id="copy"><input name="user" value="ada"><input type="password" name="pass" readonly></form>' +
      '<form id="real"><input name="user"><input type="password" name="pass"></form>'
    const scanner = createBrowserPasswordFormScanner((input) => input.value)
    const picked = pickAgentLoginForm(scanner.scan())
    expect(picked?.root).toBe(document.getElementById('real'))
  })
})

describe('applyBrowserPasswordAgentFill', () => {
  beforeEach(layOutRows)

  it('fills a password field the agent showed as plain text', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="passcode" id="pass"><button id="go">Sign in</button></form>'
    const fill = agentFill(false)
    const pass = document.getElementById('pass')
    if (pass instanceof HTMLInputElement) {
      pass.type = 'text'
    }
    expect(fill.run().outcome).toBe('filled')
    expect(pass).toHaveProperty('value', 'made-up-pass')
  })

  it('fills and submits the form a disabled fieldset does not hold', () => {
    document.body.innerHTML =
      '<form id="off"><fieldset disabled><input name="user"><input type="password" name="pass" id="off-pass">' +
      '<button id="off-go">Sign in</button></fieldset></form>' +
      '<form id="on"><input name="user"><input type="password" name="pass" id="on-pass"><button id="go">Log in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(fill.clicked).toEqual(['go'])
    expect(document.getElementById('on-pass')).toHaveProperty('value', 'made-up-pass')
    expect(document.getElementById('off-pass')).toHaveProperty('value', '')
  })

  it('skips a sign-in button a disabled fieldset holds for an enabled one', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass">' +
      '<fieldset disabled><button id="off-go">Sign in</button></fieldset>' +
      '<button id="go">Sign in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(fill.clicked).toEqual(['go'])
  })

  it('clicks the password sign-in button, not a social sign-in before it', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass">' +
      '<button type="button" id="google">Sign in with Google</button>' +
      '<button type="button" id="sso">Sign in with SSO</button>' +
      '<button type="button" id="go">Sign in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(fill.clicked).toEqual(['go'])
  })

  it('submits through a form="id" button outside the form, not one naming another form', () => {
    document.body.innerHTML =
      '<form id="login" action="/fallback"><input name="user"><input type="password" name="pass"></form>' +
      '<button id="go" form="login" formaction="/session">Sign in</button>'
    const outside = agentFill(true)
    expect(outside.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(outside.clicked).toEqual(['go'])
    expect(outside.submitters).toEqual(['go'])

    document.body.innerHTML =
      '<form id="login"><input name="user"><input type="password" name="pass">' +
      '<button id="other" form="signup">Sign in</button><button id="go">Log in</button></form>' +
      '<form id="signup"></form>'
    // happy-dom gives a button inside a form that form whatever its `form=` says; a browser does not.
    Object.defineProperty(document.getElementById('other'), 'form', {
      value: document.getElementById('signup')
    })
    const inside = agentFill(true)
    expect(inside.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(inside.clicked).toEqual(['go'])
  })

  it('checks the form before pressing a sign-in button with an empty type', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass">' +
      '<input type="checkbox" name="terms" required><button type="" id="go">Sign in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: false })
    expect(fill.clicked).toEqual([])
    expect(fill.reportSubmitted).not.toHaveBeenCalled()
  })

  it('uses the form methods even when fields shadow them', () => {
    // happy-dom has no named form properties; a browser makes each named field one, as here.
    const shadow = (form: Element | null, name: string): void => {
      const field = Object.assign(document.createElement('input'), { type: 'hidden', name })
      form?.append(field)
      Object.defineProperty(form, name, { configurable: true, value: field })
    }
    document.body.innerHTML =
      '<form id="login"><input name="user"><input type="password" name="pass"><button id="go">Sign in</button></form>'
    shadow(document.getElementById('login'), 'checkValidity')
    // Why the press is stubbed: happy-dom's own submit calls `this.checkValidity()`; a browser's does not.
    const go = document.getElementById('go')
    const press = go ? vi.spyOn(go, 'click').mockImplementation(() => {}) : null
    const named = agentFill(true)
    expect(named.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(press).toHaveBeenCalledTimes(1)

    document.body.innerHTML =
      '<form id="login"><input name="user"><input type="password" name="pass"></form>'
    shadow(document.getElementById('login'), 'requestSubmit')
    const buttonless = agentFill(true)
    expect(buttonless.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(buttonless.submitters).toEqual([''])

    document.body.innerHTML =
      '<form id="login"><input name="user"><input type="password" name="pass">' +
      '<input type="checkbox" name="terms" required><button id="go">Sign in</button></form>'
    shadow(document.getElementById('login'), 'noValidate')
    const invalid = agentFill(true)
    expect(invalid.run()).toMatchObject({ outcome: 'filled', submitted: false })
    expect(invalid.clicked).toEqual([])
  })

  it('does not submit around a sign-in button the page disabled', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass">' +
      '<button type="submit" id="go" disabled>Sign in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: false })
    expect(fill.submitters).toEqual([])
    expect(fill.reportSubmitted).not.toHaveBeenCalled()
  })

  it('submits a form that has no submit button at all', () => {
    document.body.innerHTML = '<form><input name="user"><input type="password" name="pass"></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(fill.submitters).toEqual([''])
  })

  it('clicks the sign-in button, not a forgot-password or show button before it', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass">' +
      '<button id="show">Show</button>' +
      '<button type="submit" id="forgot" formaction="/forgot">Forgot password?</button>' +
      '<button type="submit" id="go">Sign in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(fill.clicked).toEqual(['go'])
    expect(fill.reportSubmitted).toHaveBeenCalledTimes(1)
  })

  it('clicks a lone arrow submit button that has no words', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass"><button type="submit" id="go" aria-label="→"></button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: true })
    expect(fill.clicked).toEqual(['go'])
  })

  it('reports no submit when the page has no way to submit', () => {
    document.body.innerHTML = '<div><input name="user"><input type="password" name="pass"></div>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: false })
    expect(fill.reportSubmitted).not.toHaveBeenCalled()
  })

  it('does not submit, or report a submit, while a required field is empty', () => {
    document.body.innerHTML =
      '<form><input name="user"><input type="password" name="pass">' +
      '<label><input type="checkbox" name="terms" required> I agree</label>' +
      '<button type="submit" id="go">Sign in</button></form>'
    const fill = agentFill(true)
    expect(fill.run()).toMatchObject({ outcome: 'filled', submitted: false })
    expect(fill.clicked).toEqual([])
    expect(fill.reportSubmitted).not.toHaveBeenCalled()

    document.body.innerHTML =
      '<form novalidate><input name="user"><input type="password" name="pass">' +
      '<input type="checkbox" name="terms" required><button type="submit" id="go">Sign in</button></form>'
    const unchecked = agentFill(true)
    expect(unchecked.run()).toMatchObject({ outcome: 'filled', submitted: true })
  })
})

describe('isDisabledControl', () => {
  it('follows a disabled fieldset, except for its first legend', () => {
    document.body.innerHTML =
      '<fieldset disabled><legend><button id="in-legend">a</button></legend><button id="in-set">b</button>' +
      '<fieldset><legend><button id="nested-legend">c</button></legend></fieldset></fieldset>' +
      '<button id="own" disabled>d</button><button id="free">e</button>'
    const disabled = (id: string): boolean => {
      const element = document.getElementById(id)
      return element !== null && isDisabledControl(element)
    }
    expect(disabled('in-legend')).toBe(false)
    expect(disabled('in-set')).toBe(true)
    expect(disabled('nested-legend')).toBe(true)
    expect(disabled('own')).toBe(true)
    expect(disabled('free')).toBe(false)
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
