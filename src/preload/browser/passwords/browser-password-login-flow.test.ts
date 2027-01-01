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
} from '#shared/browser/passwords/browser-passwords-types'
import { installBrowserPasswordDetector } from './browser-password-detector'

const ORIGIN = 'https://app.example.com'

function isElementHidden(el: Element): boolean {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const { display, visibility } = getComputedStyle(cur)
    if (
      (cur instanceof HTMLElement && cur.hidden) ||
      display === 'none' ||
      visibility === 'hidden'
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
  for (const pw of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) {
    typeInto(pw, password)
  }
  submitForm(form)
}
const renderLogin = (
  container: HTMLElement,
  mode: 'named' | 'unnamed' | 'generated-id' | 'signup-2pw' = 'named',
  idSeq = 0
): HTMLFormElement => {
  const html: Record<typeof mode, string> = {
    named: `<form><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="current-password"><button type="submit">Sign in</button></form>`,
    unnamed: `<form><input type="email" placeholder="Email"><input type="password" placeholder="Password"><button type="submit">Sign in</button></form>`,
    'generated-id': `<form><label for=":r${idSeq === 1 ? 'a' : 'b'}:-email">Email</label><input id=":r${idSeq === 1 ? 'a' : 'b'}:-email" type="email"><label for=":r${idSeq === 1 ? 'a' : 'b'}:-password">Password</label><input id=":r${idSeq === 1 ? 'a' : 'b'}:-password" type="password"><button type="submit">Sign in</button></form>`,
    'signup-2pw': `<form><input type="email" placeholder="Email"><input type="password" placeholder="Password"><input type="password" placeholder="Confirm"><button type="submit">Create</button></form>`
  }
  container.innerHTML = html[mode]
  return container.querySelector('form')!
}
const crossDocNavigate = (
  t: BrowserPasswordLoginTracker,
  forms?: BrowserPasswordFormSummary[],
  url?: string
): void => {
  t.navigationStarted(true, url)
  t.navigated(200)
  t.documentReady()
  if (forms) {
    t.pageForms(forms)
  }
}

describe('browser password login detection invariants', () => {
  let activeTracker: BrowserPasswordLoginTracker | null = null
  let activeOffer: BrowserPasswordSucceededLogin | null = null
  const latestOffer = (): BrowserPasswordSucceededLogin | null => activeOffer
  const offeredCreds = (): [string | null | undefined, string | null | undefined] => [
    latestOffer()?.username,
    latestOffer()?.capture.newPassword ?? latestOffer()?.capture.password
  ]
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
    ;[activeOffer, offers, retractions] = [null, [], 0]
    activeTracker = new BrowserPasswordLoginTracker({
      onLoginSucceeded: (login) => void ((activeOffer = login), offers.push(login)),
      onLoginRetracted: () => void ((activeOffer = null), (retractions += 1)),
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

  it.each<[string, 'named' | 'unnamed' | 'generated-id' | 'signup-2pw', boolean, number]>([
    ['unmount + remount after 1s spinner', 'named', false, 1000],
    ['CSS hidden + shown after 1s spinner', 'named', true, 1000],
    ['unnamed React form after 1s spinner', 'unnamed', false, 1000],
    ['regenerated useId form after 1s spinner', 'generated-id', false, 1000],
    ['unnamed 2-password signup re-rendered empty', 'signup-2pw', false, 1000],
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

  it('offers the latest overlapping login only when its own form navigates', async () => {
    const first = renderLogin(document.body.appendChild(document.createElement('div')))
    const second = renderLogin(document.body.appendChild(document.createElement('div')))
    first.action = `${ORIGIN}/first`
    second.action = `${ORIGIN}/second`
    const submitBoth = async (url: string): Promise<void> => {
      fillAndSubmit(first, 'alice@example.com', 'first-input')
      fillAndSubmit(second, 'bob@example.com', 'second-input')
      crossDocNavigate(activeTracker!, [], url)
      await vi.advanceTimersByTimeAsync(3000)
    }

    await submitBoth(first.action)
    expect(offers).toEqual([])
    await submitBoth(`${second.action}?step=2`)
    expect(offeredCreds()).toEqual(['bob@example.com', 'second-input'])
  })

  it('drops rejected attempt before navigation, retracts on fast retry, preserves username, and clears it after success', async () => {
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
    expect(offeredCreds()).toEqual(['alice@example.com', 'right-2'])

    activeOffer = null
    app.innerHTML = `<form><input type="password" name="current"><button type="submit">Confirm</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'reauth-pass')
    app.innerHTML = '<main>Confirmed</main>'
    await vi.advanceTimersByTimeAsync(4000)
    expect(offeredCreds()).toEqual([null, 'reauth-pass'])

    // Slow rejection followed by an immediate retry before the 500ms DOM check still retracts.
    activeOffer = null
    fillAndSubmit(renderLogin(app, 'named'), 'bob@example.com', 'slow-bad')
    app.textContent = 'Signing in…'
    await vi.advanceTimersByTimeAsync(3500)
    expect(offeredCreds()).toEqual(['bob@example.com', 'slow-bad'])
    const fastRetry = renderLogin(app, 'named')
    await vi.advanceTimersByTimeAsync(100)
    fillAndSubmit(fastRetry, 'bob@example.com', 'slow-bad-2')
    expect(latestOffer()).toBeNull()
    await vi.advanceTimersByTimeAsync(7000)
    expect(latestOffer()).toBeNull()
  })

  it('offers to save on genuine SPA logins across two-step, slow-visible, signup->login, and formless transitions', async () => {
    const app = document.body.appendChild(document.createElement('div'))
    const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

    app.innerHTML = `<form><input type="email" name="email" autocomplete="username"><button type="submit">Continue</button></form>`
    typeInto(app.querySelector('input')!, 'a@example.com')
    submitForm(app.querySelector('form')!)
    app.innerHTML = `<form><input type="password" name="password" autocomplete="current-password"><button type="submit">Sign in</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'good-1')
    app.innerHTML = `<form><input type="email" name="invite" autocomplete="username"><button type="submit">Continue</button></form>`
    await tick(800)
    typeInto(app.querySelector('input')!, 'teammate@example.com')
    submitForm(app.querySelector('form')!)
    await tick(3000)
    expect(offeredCreds()).toEqual(['a@example.com', 'good-1'])

    activeOffer = null
    fillAndSubmit(renderLogin(app, 'named'), 'b@example.com', 'good-2')
    await tick(4000)
    app.innerHTML = '<main>Dashboard</main>'
    await tick(2000)
    expect(offeredCreds()).toEqual(['b@example.com', 'good-2'])

    activeOffer = null
    app.innerHTML = `<form><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="new-password"><button type="submit">Sign up</button></form>`
    fillAndSubmit(app.querySelector('form')!, 'c@example.com', 'new-pass-3')
    renderLogin(app, 'named')
    await tick(4000)
    expect(offeredCreds()).toEqual(['c@example.com', 'new-pass-3'])

    activeOffer = null
    app.innerHTML = `<div><input id="login-password1" type="password"><button type="button">Sign in</button></div>`
    typeInto(app.querySelector('input')!, 'good-4')
    dispatchTrusted(app.querySelector('button')!, new MouseEvent('click', { bubbles: true }))
    app.innerHTML = `<div><input id="webhook-secret2" type="password"></div>`
    await tick(4000)
    expect(offeredCreds()).toEqual([null, 'good-4'])
  })

  it('preserves form-return checks across changed action paths, unnamed forms, and password->username reloads', async () => {
    const app = document.body.appendChild(document.createElement('div'))
    const summary = (
      kind: BrowserPasswordFormSummary['kind'],
      usernameFieldName: string | null,
      passwordFieldName: string | null,
      action: string | null
    ): BrowserPasswordFormSummary => ({
      formSignature: 'next',
      kind,
      usernameFieldName,
      passwordFieldName,
      action
    })

    app.innerHTML = `<form action="https://app.example.com/auth"><input type="password" name="password"><button type="submit">Sign in</button></form>`
    fillAndSubmit(app.querySelector('form')!, null, 'bad-step2')
    crossDocNavigate(activeTracker!, [
      summary('username-only', 'email', null, 'https://app.example.com/auth')
    ])
    await vi.advanceTimersByTimeAsync(3500)
    expect(offers).toEqual([])

    const loginHtml = (action: string) =>
      `<form action="${action}"><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="current-password"><button type="submit">Sign in</button></form>`
    app.innerHTML = loginHtml('https://app.example.com/login')
    fillAndSubmit(app.querySelector('form')!, 'alice@example.com', 'bad-path-retry')
    crossDocNavigate(activeTracker!, [
      summary('login', 'email', 'password', 'https://app.example.com/login/retry')
    ])
    await vi.advanceTimersByTimeAsync(3500)
    expect(offers).toEqual([])

    // Same-document spinner retry whose remounted form posts to a rotated action path.
    app.innerHTML = loginHtml('https://app.example.com/auth/attempt-1')
    fillAndSubmit(app.querySelector('form')!, 'alice@example.com', 'bad-spa-path')
    app.textContent = 'Signing in…'
    await vi.advanceTimersByTimeAsync(1000)
    app.innerHTML = loginHtml('https://app.example.com/auth/attempt-2')
    await vi.advanceTimersByTimeAsync(7000)
    expect(offers).toEqual([])

    // Genuine login that lands on a password-change form still offers to save.
    app.innerHTML = loginHtml('https://app.example.com/login')
    fillAndSubmit(app.querySelector('form')!, 'alice@example.com', 'good-login')
    crossDocNavigate(activeTracker!, [
      summary('change', 'email', 'password', 'https://app.example.com/settings/password')
    ])
    await vi.advanceTimersByTimeAsync(3000)
    expect(offeredCreds()).toEqual(['alice@example.com', 'good-login'])

    activeOffer = null
    offers = []
    const unnamed = renderLogin(app, 'unnamed')
    fillAndSubmit(unnamed, 'alice@example.com', 'bad-post')
    crossDocNavigate(activeTracker!, [summary('login', null, null, null)])
    await vi.advanceTimersByTimeAsync(3500)
    expect(offers).toEqual([])

    fillAndSubmit(unnamed, null, 'good-post')
    crossDocNavigate(activeTracker!, [])
    await vi.advanceTimersByTimeAsync(3000)
    expect(offeredCreds()).toEqual(['alice@example.com', 'good-post'])
  })
})
