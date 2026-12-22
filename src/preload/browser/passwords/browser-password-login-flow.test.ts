// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserPasswordLoginTracker,
  type BrowserPasswordSucceededLogin
} from '../../../main/browser-passwords/browser-password-login-tracker'
import {
  readBrowserPasswordCapture,
  readBrowserPasswordFormSummaries,
  readBrowserPasswordSubmitted,
  readBrowserPasswordToken
} from '../../../main/browser-passwords/browser-password-guest-payloads'
import {
  BROWSER_PASSWORDS_GUEST_CHANNELS,
  BROWSER_PASSWORDS_TO_GUEST_CHANNELS,
  type BrowserPasswordFormSummary
} from '../../../shared/browser/passwords/browser-passwords-types'
import { installBrowserPasswordDetector } from './browser-password-detector'

const ORIGIN = 'https://app.example.com'

function isElementHidden(element: Element): boolean {
  for (let current: Element | null = element; current; current = current.parentElement) {
    const style = getComputedStyle(current)
    if (
      (current instanceof HTMLElement && current.hidden) ||
      style.display === 'none' ||
      style.visibility === 'hidden'
    ) {
      return true
    }
  }
  return false
}

const dispatchTrusted = (target: EventTarget, event: Event): void => {
  Object.defineProperty(event, 'isTrusted', { value: true })
  target.dispatchEvent(event)
}

const typeInto = (input: HTMLInputElement, value: string): void => {
  input.value = value
  dispatchTrusted(input, new Event('input', { bubbles: true, composed: true }))
}

const submitForm = (form: HTMLFormElement): void =>
  dispatchTrusted(form, new Event('submit', { bubbles: true, cancelable: true }))

const fillAndSubmit = (form: HTMLFormElement, email: string | null, password: string): void => {
  if (email !== null) {
    typeInto(form.querySelector('input[type="email"]')!, email)
  }
  typeInto(form.querySelector('input[type="password"]')!, password)
  submitForm(form)
}

function renderLogin(
  container: HTMLElement,
  mode: 'named' | 'unnamed' | 'generated-id' = 'named',
  idSeq = 0
): HTMLFormElement {
  container.innerHTML =
    mode === 'unnamed'
      ? `<form><input type="email" placeholder="Email"><input type="password" placeholder="Password"><button type="submit">Sign in</button></form>`
      : mode === 'generated-id'
        ? `<form><label for=":r${idSeq}:">Email</label><input id=":r${idSeq}:" type="email"><label for=":r${idSeq + 1}:">Password</label><input id=":r${idSeq + 1}:" type="password"><button type="submit">Sign in</button></form>`
        : `<form><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="current-password"><button type="submit">Sign in</button></form>`
  return container.querySelector('form')!
}

function crossDocNavigate(
  tracker: BrowserPasswordLoginTracker,
  forms?: BrowserPasswordFormSummary[]
): void {
  tracker.navigationStarted(true)
  tracker.navigated(200)
  tracker.documentReady()
  if (forms) {
    tracker.pageForms(forms)
  }
}

describe('browser password login detection invariants', () => {
  let activeTracker: BrowserPasswordLoginTracker | null = null
  let activeOffer: BrowserPasswordSucceededLogin | null = null
  const latestOffer = (): BrowserPasswordSucceededLogin | null => activeOffer
  let offers: BrowserPasswordSucceededLogin[] = []
  let retractions = 0

  beforeAll(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const hidden = !this.isConnected || isElementHidden(this)
      return new DOMRect(0, 0, hidden ? 0 : 200, hidden ? 0 : 32)
    })

    const listeners = new Map<string, ((payload: unknown) => void)[]>()
    const ch = BROWSER_PASSWORDS_GUEST_CHANNELS
    const forward =
      <T>(read: (p: unknown) => T | null, apply: (t: BrowserPasswordLoginTracker, v: T) => void) =>
      (tracker: BrowserPasswordLoginTracker, payload: unknown): void => {
        const value = read(payload)
        if (value) {
          apply(tracker, value)
        }
      }
    const readSig = (p: unknown): string | null => readBrowserPasswordToken(p, 'formSignature')
    const handlers: Record<string, (t: BrowserPasswordLoginTracker, p: unknown) => void> = {
      [ch.typed]: forward(readBrowserPasswordCapture, (t, c) => t.typed(ORIGIN, c)),
      [ch.submitted]: forward(readBrowserPasswordSubmitted, (t, s) => t.submitted(ORIGIN, s)),
      [ch.formGone]: forward(readSig, (t, sig) => t.formGone(sig)),
      [ch.formReturned]: forward(readSig, (t, sig) => t.formReturned(sig)),
      [ch.pageForms]: forward(readBrowserPasswordFormSummaries, (t, f) => t.pageForms(f))
    }
    installBrowserPasswordDetector({
      send: (channel, payload) => activeTracker && handlers[channel]?.(activeTracker, payload),
      on: (channel, listener) =>
        void listeners.set(channel, [...(listeners.get(channel) ?? []), listener])
    })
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
    vi.setSystemTime(Date.now() + 60_000)
    document.body.innerHTML = ''
    activeOffer = null
    offers = []
    retractions = 0
    activeTracker = new BrowserPasswordLoginTracker({
      onLoginSucceeded: (login) => {
        activeOffer = login
        offers.push(login)
      },
      onLoginRetracted: () => {
        activeOffer = null
        retractions += 1
      },
      schedule: (delayMs, run) => {
        const timer = setTimeout(run, delayMs)
        return () => clearTimeout(timer)
      },
      now: Date.now
    })
  })

  afterEach(async () => {
    activeTracker?.dispose()
    activeTracker = null
    document.body.innerHTML = ''
    await vi.advanceTimersByTimeAsync(15_000)
  })

  it.each<[string, 'named' | 'unnamed' | 'generated-id', boolean, number]>([
    ['unmount + remount after 1s spinner', 'named', false, 1000],
    ['CSS hidden + shown after 1s spinner', 'named', true, 1000],
    ['unnamed React form after 1s spinner', 'unnamed', false, 1000],
    ['regenerated useId form after 1s spinner', 'generated-id', false, 1000],
    ['fast <500ms remount rejection', 'named', false, 150],
    ['late rejection right before settle', 'named', false, 2800],
    ['slow >3s spinner retracts provisional offer', 'named', false, 3500]
  ])(
    'leaves no active offer when a rejected form returns (%s)',
    async (_l, mode, hide, delayMs) => {
      const app = document.body.appendChild(document.createElement('div'))
      const form = renderLogin(app, mode, 1)
      fillAndSubmit(form, 'alice@example.com', 'wrong-pass')
      if (hide) {
        form.hidden = true
        await vi.advanceTimersByTimeAsync(delayMs)
        form.hidden = false
      } else {
        app.textContent = 'Signing in…'
        await vi.advanceTimersByTimeAsync(delayMs)
        renderLogin(app, mode, 5)
      }
      await vi.advanceTimersByTimeAsync(7000)
      expect(activeOffer).toBeNull()
      expect(delayMs < 3000 ? offers : retractions).toEqual(delayMs < 3000 ? [] : 1)
    }
  )

  it('drops unnamed 2-password signup forms re-rendered empty after a spinner', async () => {
    const app = document.body.appendChild(document.createElement('div'))
    const renderSignup = (): HTMLFormElement => {
      app.innerHTML = `<form><input type="email" placeholder="Email"><input type="password" placeholder="Password"><input type="password" placeholder="Confirm"><button type="submit">Create</button></form>`
      return app.querySelector('form')!
    }
    const [email, pw1, pw2] = Array.from(renderSignup().querySelectorAll('input'))
    typeInto(email!, 'alice@example.com')
    typeInto(pw1!, 'weak123')
    typeInto(pw2!, 'weak123')
    submitForm(app.querySelector('form')!)
    app.textContent = 'Creating account…'
    await vi.advanceTimersByTimeAsync(1000)
    renderSignup()
    await vi.advanceTimersByTimeAsync(7000)
    expect(offers).toEqual([])
  })

  it('drops rejected attempt before navigation, preserves username for retry, and clears it after success', async () => {
    const app = document.body.appendChild(document.createElement('div'))
    fillAndSubmit(renderLogin(app, 'named'), 'alice@example.com', 'wrong-1')
    app.textContent = 'Signing in…'
    await vi.advanceTimersByTimeAsync(1000)
    const retry = renderLogin(app, 'named')
    retry.querySelector<HTMLInputElement>('input[type="email"]')!.value = 'alice@example.com'
    await vi.advanceTimersByTimeAsync(600)

    crossDocNavigate(activeTracker!)
    await vi.advanceTimersByTimeAsync(4000)
    expect(offers).toEqual([])

    fillAndSubmit(retry, null, 'right-2')
    app.innerHTML = '<main>Dashboard</main>'
    await vi.advanceTimersByTimeAsync(4000)
    expect([latestOffer()?.username, latestOffer()?.capture.password]).toEqual([
      'alice@example.com',
      'right-2'
    ])

    activeOffer = null
    app.innerHTML = `<form><input type="password" name="current"><button type="submit">Confirm</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'reauth-pass')
    app.innerHTML = '<main>Confirmed</main>'
    await vi.advanceTimersByTimeAsync(4000)
    expect([latestOffer()?.username, latestOffer()?.capture.password]).toEqual([
      null,
      'reauth-pass'
    ])
  })

  it('offers to save on genuine SPA logins across two-step, slow-visible, signup->login, and formless transitions', async () => {
    const app = document.body.appendChild(document.createElement('div'))

    app.innerHTML = `<form><input type="email" name="email" autocomplete="username"><button type="submit">Continue</button></form>`
    typeInto(app.querySelector('input')!, 'a@example.com')
    submitForm(app.querySelector('form')!)
    app.innerHTML = `<form><input type="password" name="password" autocomplete="current-password"><button type="submit">Sign in</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'good-1')
    app.innerHTML = `<form><input type="email" name="invite" autocomplete="username"><button type="submit">Continue</button></form>`
    await vi.advanceTimersByTimeAsync(800)
    typeInto(app.querySelector('input')!, 'teammate@example.com')
    submitForm(app.querySelector('form')!)
    await vi.advanceTimersByTimeAsync(3000)
    expect([latestOffer()?.username, latestOffer()?.capture.password]).toEqual([
      'a@example.com',
      'good-1'
    ])

    activeOffer = null
    fillAndSubmit(renderLogin(app, 'named'), 'b@example.com', 'good-2')
    await vi.advanceTimersByTimeAsync(4000)
    app.innerHTML = '<main>Dashboard</main>'
    await vi.advanceTimersByTimeAsync(2000)
    expect([latestOffer()?.username, latestOffer()?.capture.password]).toEqual([
      'b@example.com',
      'good-2'
    ])

    activeOffer = null
    app.innerHTML = `<form><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="new-password"><button type="submit">Sign up</button></form>`
    fillAndSubmit(app.querySelector('form')!, 'c@example.com', 'new-pass-3')
    renderLogin(app, 'named')
    await vi.advanceTimersByTimeAsync(4000)
    expect([latestOffer()?.username, latestOffer()?.capture.newPassword]).toEqual([
      'c@example.com',
      'new-pass-3'
    ])

    activeOffer = null
    app.innerHTML = `<div><input type="email" name="email"><input type="password" name="password"><button type="button">Sign in</button></div>`
    typeInto(app.querySelector('input[type="email"]')!, 'd@example.com')
    typeInto(app.querySelector('input[type="password"]')!, 'good-4')
    dispatchTrusted(app.querySelector('button')!, new MouseEvent('click', { bubbles: true }))
    app.innerHTML = `<div><input type="password" name="webhook_secret"></div>`
    await vi.advanceTimersByTimeAsync(4000)
    expect([latestOffer()?.username, latestOffer()?.capture.password]).toEqual([
      'd@example.com',
      'good-4'
    ])
  })

  it('preserves cross-document form-return checks for unnamed forms and password->username reloads', async () => {
    const app = document.body.appendChild(document.createElement('div'))

    app.innerHTML = `<form action="https://app.example.com/auth"><input type="password" name="password"><button type="submit">Sign in</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'bad-step2')
    crossDocNavigate(activeTracker!, [
      {
        formSignature: 'next-doc-step1',
        kind: 'username-only',
        usernameFieldName: 'email',
        passwordFieldName: null,
        action: 'https://app.example.com/auth'
      }
    ])
    await vi.advanceTimersByTimeAsync(3500)
    expect(offers).toEqual([])

    const unnamed = renderLogin(app, 'unnamed')
    fillAndSubmit(unnamed, 'alice@example.com', 'bad-post')
    crossDocNavigate(activeTracker!, [
      {
        formSignature: 'next-doc-unnamed',
        kind: 'login',
        usernameFieldName: null,
        passwordFieldName: null,
        action: null
      }
    ])
    await vi.advanceTimersByTimeAsync(3500)
    expect(offers).toEqual([])

    fillAndSubmit(unnamed, null, 'good-post')
    crossDocNavigate(activeTracker!, [])
    await vi.advanceTimersByTimeAsync(3000)
    expect(activeOffer?.capture.password).toBe('good-post')
  })
})
