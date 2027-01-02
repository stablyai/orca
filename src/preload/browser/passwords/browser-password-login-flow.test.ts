// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BrowserPasswordLoginTracker,
  type BrowserPasswordSucceededLogin
} from '../../../main/browser-passwords/browser-password-login-tracker'
import {
  readBrowserPasswordCapture,
  readBrowserPasswordFormSummaries,
  readBrowserPasswordNavigationInput,
  readBrowserPasswordSubmitted,
  readBrowserPasswordToken
} from '#shared/browser/passwords/browser-password-guest-payloads'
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
const fieldOf = (form: HTMLFormElement, type: 'email' | 'password'): HTMLInputElement =>
  form.querySelector<HTMLInputElement>(`input[type="${type}"]`)!
const renderActionForms = (
  container: HTMLElement,
  specs: (string | { action: string; formAction?: string })[]
): HTMLFormElement[] => {
  container.innerHTML = specs
    .map((spec, i) => {
      const action = typeof spec === 'string' ? spec : spec.action
      const formAction = typeof spec === 'string' ? undefined : spec.formAction
      return `<form action="${ORIGIN}${action}"><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="current-password"><button type="submit"${formAction ? ` formaction="${ORIGIN}${formAction}"` : ''}>Submit ${i + 1}</button></form>`
    })
    .join('')
  return Array.from(container.querySelectorAll('form'))
}
const submitWith = (form: HTMLFormElement, submitter: HTMLElement): void => {
  const event = new Event('submit', { bubbles: true, cancelable: true })
  Object.defineProperties(event, { isTrusted: { value: true }, submitter: { value: submitter } })
  form.dispatchEvent(event)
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
const departAndNavigate = (
  t: BrowserPasswordLoginTracker,
  options?: { sourceElement?: Element | null; forms?: BrowserPasswordFormSummary[]; url?: string }
): void => {
  const controller = new AbortController()
  const navEvent = new Event('navigate', { cancelable: true })
  Object.defineProperties(navEvent, {
    isTrusted: { value: true },
    destination: { value: { sameDocument: false } },
    sourceElement: { value: options?.sourceElement ?? null },
    signal: { value: controller.signal }
  })
  window.navigation.dispatchEvent(navEvent)
  dispatchTrusted(window, new Event('beforeunload'))
  crossDocNavigate(t, options?.forms ?? [], options?.url)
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
  const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  const reset = (): void => void ((activeOffer = null), (offers = []))
  const depart = async (options?: Parameters<typeof departAndNavigate>[1]): Promise<void> => {
    departAndNavigate(activeTracker!, options)
    await tick(3000)
  }

  beforeAll(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const navigation = Object.assign(new EventTarget(), {
      currentEntry: { id: 'entry-1' }
    })
    Object.defineProperty(window, 'navigation', { value: navigation, configurable: true })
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
      [ch.navigationInput]: forward(readBrowserPasswordNavigationInput, (t, n) =>
        t.navigationInput(ORIGIN, n.username, n.action, n.formSignature)
      ),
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
    Reflect.deleteProperty(window, 'navigation')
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

  it('restores the save offer when in-flight edits are reverted, while still vetoing unrestored edits', async () => {
    const app = document.body.appendChild(document.createElement('div'))

    // SPA: editing and restoring username still offers to save when the form disappears.
    let form = renderLogin(app, 'named')
    let email = fieldOf(form, 'email')
    let password = fieldOf(form, 'password')
    fillAndSubmit(form, 'alice@example.com', 'secret-1')
    typeInto(email, 'alice@example.comx')
    typeInto(email, 'alice@example.com')
    app.innerHTML = '<main>Dashboard</main>'
    await tick(4000)
    expect(offeredCreds()).toEqual(['alice@example.com', 'secret-1'])

    // SPA: editing both fields and restoring only one still suppresses the offer.
    reset()
    form = renderLogin(app, 'named')
    ;[email, password] = [fieldOf(form, 'email'), fieldOf(form, 'password')]
    fillAndSubmit(form, 'alice@example.com', 'secret-2')
    typeInto(email, 'bob@example.com')
    typeInto(password, 'other-pass')
    typeInto(email, 'alice@example.com')
    app.innerHTML = '<main>Dashboard</main>'
    await tick(4000)
    expect(offers).toEqual([])

    // SPA: untrusted page reset before unmount does not suppress the offer.
    reset()
    form = renderLogin(app, 'named')
    ;[email, password] = [fieldOf(form, 'email'), fieldOf(form, 'password')]
    fillAndSubmit(form, 'alice@example.com', 'secret-3')
    email.value = ''
    password.value = ''
    email.dispatchEvent(new Event('input', { bubbles: true }))
    app.innerHTML = '<main>Dashboard</main>'
    await tick(4000)
    expect(offeredCreds()).toEqual(['alice@example.com', 'secret-3'])

    // Cross-document: editing and restoring username (within or past 300ms) or clearing and restoring password still offers.
    for (const [pass, field, editTo, waitMs] of [
      ['secret-4', 'email', 'alice@example.comx', 0],
      ['secret-5', 'email', 'bob@example.com', 400],
      ['secret-6', 'password', '', 400]
    ] as const) {
      reset()
      form = renderLogin(app, 'named')
      const target = fieldOf(form, field)
      fillAndSubmit(form, 'alice@example.com', pass)
      typeInto(target, editTo)
      if (waitMs) {
        await tick(waitMs)
      }
      typeInto(target, field === 'email' ? 'alice@example.com' : pass)
      await depart({ sourceElement: form, url: `${ORIGIN}/dashboard` })
      expect(offeredCreds()).toEqual(['alice@example.com', pass])
    }

    // Cross-document: unrestored edit within 300ms still vetoes the offer, even if form unmounts first.
    reset()
    form = renderLogin(app, 'named')
    fillAndSubmit(form, 'alice@example.com', 'secret-7')
    typeInto(fieldOf(form, 'email'), 'bob@example.com')
    app.innerHTML = ''
    await depart({ url: `${ORIGIN}/dashboard` })
    expect(offers).toEqual([])

    // Cross-document: formaction submitter edit + restore past 300ms still respects competing actions.
    for (const [dest, expected] of [
      [`${ORIGIN}/first`, []],
      [`${ORIGIN}/alt`, ['alice@example.com', 'secret-8']]
    ] as const) {
      reset()
      const [first, second] = renderActionForms(app, [
        '/first',
        { action: '/default', formAction: '/alt' }
      ])
      const secondEmail = fieldOf(second, 'email')
      const altButton = second.querySelector<HTMLButtonElement>('button')!
      fillAndSubmit(first, 'other@example.com', 'first-pass')
      typeInto(secondEmail, 'alice@example.com')
      typeInto(fieldOf(second, 'password'), 'secret-8')
      submitWith(second, altButton)
      typeInto(secondEmail, 'alice@example.comx')
      await tick(400)
      typeInto(secondEmail, 'alice@example.com')
      await depart({ sourceElement: altButton, url: dest })
      expect(expected.length ? offeredCreds() : offers).toEqual(expected)
    }

    // Cross-document: typing into Form B then editing + restoring Form A must NOT save Form A when Form B script-navigates.
    reset()
    const [formA, formB] = renderActionForms(app, ['/first', '/second'])
    const emailA = fieldOf(formA, 'email')
    fillAndSubmit(formA, 'alice@example.com', 'secret-a')
    typeInto(fieldOf(formB, 'email'), 'bob@example.com')
    typeInto(fieldOf(formB, 'password'), 'secret-b')
    typeInto(emailA, 'alice@example.comx')
    typeInto(emailA, 'alice@example.com')
    await depart({ url: `${ORIGIN}/second` })
    expect(offers).toEqual([])

    // Oversize/rejected submission on Form B stays invalidated even after editing + restoring Form A.
    reset()
    const [validForm, oversizeForm] = renderActionForms(app, ['/first', '/second'])
    const validEmail = fieldOf(validForm, 'email')
    fillAndSubmit(validForm, 'alice@example.com', 'secret-valid')
    fillAndSubmit(oversizeForm, 'bob@example.com', 'x'.repeat(2000))
    typeInto(validEmail, 'alice@example.comx')
    typeInto(validEmail, 'alice@example.com')
    await depart({ url: `${ORIGIN}/dashboard` })
    expect(offers).toEqual([])

    // Page-prefilled (untracked) username edited and restored to the prefilled value stays vetoed.
    reset()
    form = renderLogin(app, 'named')
    email = fieldOf(form, 'email')
    email.value = 'prefilled@example.com'
    fillAndSubmit(form, null, 'secret-prefill')
    typeInto(email, 'prefilled@example.comx')
    typeInto(email, 'prefilled@example.com')
    app.innerHTML = '<main>Dashboard</main>'
    await tick(4000)
    expect(offers).toEqual([])

    // 2-password signup confirmPassword: unrestored edit vetoes, restored edit offers.
    for (const [pass, restore] of [
      ['signup-1', false],
      ['signup-2', true]
    ] as const) {
      reset()
      form = renderLogin(app, 'signup-2pw')
      const [, confirm] = Array.from(
        form.querySelectorAll<HTMLInputElement>('input[type="password"]')
      )
      fillAndSubmit(form, 'alice@example.com', pass)
      typeInto(confirm, 'signup-mismatch')
      if (restore) {
        typeInto(confirm, pass)
      }
      app.innerHTML = '<main>Dashboard</main>'
      await tick(4000)
      expect(restore ? offeredCreds() : offers).toEqual(restore ? ['alice@example.com', pass] : [])
    }

    // Show-password toggle (type="text"): clearing unrestored still vetoes; restoring offers.
    for (const [pass, restore] of [
      ['toggle-1', false],
      ['toggle-2', true]
    ] as const) {
      reset()
      form = renderLogin(app, 'named')
      password = fieldOf(form, 'password')
      fillAndSubmit(form, 'alice@example.com', pass)
      password.type = 'text'
      typeInto(password, '')
      if (restore) {
        typeInto(password, pass)
      }
      await depart({ sourceElement: form, url: `${ORIGIN}/dashboard` })
      expect(restore ? offeredCreds() : offers).toEqual(restore ? ['alice@example.com', pass] : [])
    }
  })

  it('keeps unrestored edits vetoed across form-gone discard and preserves formaction offers against later competing edits', async () => {
    const app = document.body.appendChild(document.createElement('div'))

    // Unrestored password clear past 300ms + form unmount + sendFormGone discard + redirect before 6s must stay vetoed.
    let form = renderLogin(app, 'named')
    fillAndSubmit(form, 'alice@example.com', 'discard-1')
    typeInto(fieldOf(form, 'password'), '')
    await tick(400)
    app.innerHTML = '<main>Loading…</main>'
    await tick(3200)
    await depart({ url: `${ORIGIN}/dashboard` })
    expect(offers).toEqual([])

    // Unrestored username edit + unmount + sendFormGone discard + redirect to form's own action must stay vetoed.
    reset()
    ;[form] = renderActionForms(app, ['/login'])
    fillAndSubmit(form, 'alice@example.com', 'discard-2')
    typeInto(fieldOf(form, 'email'), 'bob@example.com')
    app.innerHTML = '<main>Loading…</main>'
    await tick(3400)
    await depart({ url: `${ORIGIN}/login` })
    expect(offers).toEqual([])

    // Form B password clear (including show-password toggle) and oversize unsubmitted capture stay sticky after Form A edit+restore.
    for (const [badB, toggleText] of [
      ['', false],
      ['', true],
      ['x'.repeat(2000), false]
    ] as const) {
      reset()
      const [formA, formB] = renderActionForms(app, ['/first', '/second'])
      const [emailA, pwB] = [fieldOf(formA, 'email'), fieldOf(formB, 'password')]
      fillAndSubmit(formA, 'alice@example.com', 'sticky-a')
      if (badB === '') {
        typeInto(pwB, 'temp')
        await tick(400)
      }
      if (toggleText) {
        pwB.type = 'text'
      }
      typeInto(pwB, badB)
      await tick(400)
      typeInto(emailA, 'alice@example.comx')
      typeInto(emailA, 'alice@example.com')
      await depart({ url: `${ORIGIN}/first` })
      expect(offers).toEqual([])
    }

    // Form A edit (>300ms) -> Form B typed (>300ms) -> Form A restore -> Form A's own action still offers, Form B's drops.
    for (const [useFormAction, dest, expected] of [
      [false, `${ORIGIN}/first`, ['alice@example.com', 'interleaved-1']],
      [false, `${ORIGIN}/second`, []],
      [true, `${ORIGIN}/alt`, ['alice@example.com', 'interleaved-2']],
      [true, `${ORIGIN}/second`, []]
    ] as const) {
      reset()
      const [formA, formB] = renderActionForms(app, [
        useFormAction ? { action: '/first', formAction: '/alt' } : '/first',
        '/second'
      ])
      const emailA = fieldOf(formA, 'email')
      const btnA = formA.querySelector<HTMLButtonElement>('button')!
      typeInto(emailA, 'alice@example.com')
      typeInto(fieldOf(formA, 'password'), useFormAction ? 'interleaved-2' : 'interleaved-1')
      submitWith(formA, btnA)
      typeInto(emailA, 'alice@example.comx')
      await tick(400)
      typeInto(fieldOf(formB, 'email'), 'bob@example.com')
      typeInto(fieldOf(formB, 'password'), 'bob-pass')
      await tick(400)
      typeInto(emailA, 'alice@example.com')
      await depart({ sourceElement: btnA, url: dest })
      expect(expected.length ? offeredCreds() : offers).toEqual(expected)
    }

    // formaction submit -> edit+restore -> competing Form B typed -> navigating to /alt still offers, /second drops.
    for (const [dest, expected] of [
      [`${ORIGIN}/alt`, ['alice@example.com', 'alt-pass']],
      [`${ORIGIN}/second`, []]
    ] as const) {
      reset()
      const [formA, formB] = renderActionForms(app, [
        { action: '/default', formAction: '/alt' },
        '/second'
      ])
      const emailA = fieldOf(formA, 'email')
      const altButton = formA.querySelector<HTMLButtonElement>('button')!
      typeInto(emailA, 'alice@example.com')
      typeInto(fieldOf(formA, 'password'), 'alt-pass')
      submitWith(formA, altButton)
      typeInto(emailA, 'alice@example.comx')
      await tick(400)
      typeInto(emailA, 'alice@example.com')
      typeInto(fieldOf(formB, 'email'), 'bob@example.com')
      typeInto(fieldOf(formB, 'password'), 'bob-pass')
      await tick(400)
      await depart({ sourceElement: altButton, url: dest })
      expect(expected.length ? offeredCreds() : offers).toEqual(expected)
    }

    // Repeated edits to the same competing Form B before and after Form A edit+restore must not double-count Form B,
    // whether the departure happens after or before the 300ms typing debounce.
    for (const waitAfterSecondEdit of [true, false]) {
      reset()
      const [repeatA, repeatB] = renderActionForms(app, ['/first', '/second'])
      const [repeatEmailA, repeatEmailB] = [fieldOf(repeatA, 'email'), fieldOf(repeatB, 'email')]
      fillAndSubmit(repeatA, 'alice@example.com', 'repeat-a')
      typeInto(repeatEmailB, 'bob@example.com')
      typeInto(fieldOf(repeatB, 'password'), 'bob-pass')
      await tick(400)
      typeInto(repeatEmailA, 'alice@example.comx')
      typeInto(repeatEmailA, 'alice@example.com')
      typeInto(repeatEmailB, 'bob2@example.com')
      if (waitAfterSecondEdit) {
        await tick(400)
      }
      await depart({ sourceElement: repeatA, url: `${ORIGIN}/first` })
      expect(offeredCreds()).toEqual(['alice@example.com', 'repeat-a'])
    }

    // A distinct 3rd form sharing Form B's endpoint still collapses requiredAction to null on immediate departure.
    reset()
    const [thirdA, thirdB, thirdC] = renderActionForms(app, ['/first', '/second', '/second'])
    const thirdEmailA = fieldOf(thirdA, 'email')
    fillAndSubmit(thirdA, 'alice@example.com', 'third-a')
    typeInto(fieldOf(thirdB, 'email'), 'bob@example.com')
    typeInto(fieldOf(thirdB, 'password'), 'bob-pass')
    await tick(400)
    typeInto(thirdEmailA, 'alice@example.comx')
    typeInto(thirdEmailA, 'alice@example.com')
    typeInto(fieldOf(thirdC, 'email'), 'carol@example.com')
    typeInto(fieldOf(thirdC, 'password'), 'carol-pass')
    await depart({ sourceElement: thirdA, url: `${ORIGIN}/first` })
    expect(offers).toEqual([])

    // Mutating competing Form B's action to a 3rd endpoint and reverting it collapses requiredAction to null.
    reset()
    const [mutA, mutB] = renderActionForms(app, ['/first', '/second'])
    const [mutEmailA, mutEmailB] = [fieldOf(mutA, 'email'), fieldOf(mutB, 'email')]
    fillAndSubmit(mutA, 'alice@example.com', 'mut-a')
    typeInto(mutEmailB, 'bob@example.com')
    typeInto(fieldOf(mutB, 'password'), 'bob-pass')
    await tick(400)
    typeInto(mutEmailA, 'alice@example.comx')
    typeInto(mutEmailA, 'alice@example.com')
    mutB.action = `${ORIGIN}/third`
    typeInto(mutEmailB, 'bob2@example.com')
    await tick(400)
    mutB.action = `${ORIGIN}/second`
    typeInto(mutEmailB, 'bob3@example.com')
    await tick(400)
    await depart({ sourceElement: mutA, url: `${ORIGIN}/first` })
    expect(offers).toEqual([])
  })

  it('offers a corrected same-form retry after editing a competing form while keeping competitor guards', async () => {
    const app = document.body.appendChild(document.createElement('div'))

    // Form A fails inline with competing Form B (typed or previously submitted), then Form A is corrected & resubmitted.
    for (const [submitBFirst, dest, expected] of [
      [false, `${ORIGIN}/first`, ['alice@example.com', 'right-pass']],
      [false, `${ORIGIN}/second`, []],
      [true, `${ORIGIN}/first`, ['alice@example.com', 'right-pass']],
      [true, `${ORIGIN}/second`, []]
    ] as const) {
      reset()
      const [formA, formB] = renderActionForms(app, ['/first', '/second'])
      if (submitBFirst) {
        fillAndSubmit(formB, 'bob@example.com', 'bob-pass')
        fillAndSubmit(formA, 'alice@example.com', 'wrong-pass')
      } else {
        fillAndSubmit(formA, 'alice@example.com', 'wrong-pass')
        typeInto(fieldOf(formB, 'email'), 'bob@example.com')
        typeInto(fieldOf(formB, 'password'), 'bob-pass')
      }
      typeInto(fieldOf(formA, 'password'), 'right-pass')
      submitForm(formA)
      await depart({ sourceElement: formA, url: dest })
      expect(expected.length ? offeredCreds() : offers).toEqual(expected)
    }

    // Colliding action, 3rd form (before or after editing Form A), or mutated Form B action stays blocked.
    for (const mode of [
      'collide',
      'third-before-a',
      'third-after-a',
      'mutate-b-after-a'
    ] as const) {
      reset()
      const three = mode === 'third-before-a' || mode === 'third-after-a'
      const [formA, formB, formC] = renderActionForms(
        app,
        three ? ['/first', '/second', '/third'] : ['/first', '/second']
      )
      fillAndSubmit(formA, 'alice@example.com', 'wrong-pass')
      typeInto(fieldOf(formB, 'password'), 'bob-pass')
      if (mode === 'third-before-a') {
        typeInto(fieldOf(formC!, 'password'), 'carol-pass')
      }
      typeInto(fieldOf(formA, 'password'), 'right-pass')
      if (mode === 'third-after-a') {
        typeInto(fieldOf(formC!, 'password'), 'carol-pass')
      } else if (mode === 'mutate-b-after-a') {
        formB.action = `${ORIGIN}/third`
        typeInto(fieldOf(formB, 'password'), 'bob-mutated')
      } else if (mode === 'collide') {
        formA.action = `${ORIGIN}/second`
      }
      submitForm(formA)
      await depart({
        sourceElement: formA,
        url: `${ORIGIN}${mode === 'collide' ? '/second' : '/first'}`
      })
      expect(offers).toEqual([])
    }

    // Editing Form B again after correcting and resubmitting Form A does not double-count Form B.
    reset()
    const [reeditA, reeditB] = renderActionForms(app, ['/first', '/second'])
    fillAndSubmit(reeditA, 'alice@example.com', 'wrong-pass')
    typeInto(fieldOf(reeditB, 'password'), 'bob-pass')
    typeInto(fieldOf(reeditA, 'password'), 'right-reedit')
    submitForm(reeditA)
    typeInto(fieldOf(reeditB, 'password'), 'bob-pass-2')
    await tick(400)
    await depart({ sourceElement: reeditA, url: `${ORIGIN}/first` })
    expect(offeredCreds()).toEqual(['alice@example.com', 'right-reedit'])

    // Unrestored edit on a formaction submission invalidates it even if navigation races past beforeunload.
    reset()
    const [altForm] = renderActionForms(app, [{ action: '/first', formAction: '/alt' }])
    typeInto(fieldOf(altForm, 'email'), 'alice@example.com')
    typeInto(fieldOf(altForm, 'password'), 'wrong-alt')
    submitWith(altForm, altForm.querySelector<HTMLButtonElement>('button')!)
    typeInto(fieldOf(altForm, 'password'), 'new-alt')
    await tick(400)
    crossDocNavigate(activeTracker!, [], `${ORIGIN}/alt`)
    await tick(3000)
    expect(offers).toEqual([])
  })

  it('allows a script-navigated retry after 6s to clear sticky invalidation while keeping pre-6s vetoes', async () => {
    const app = document.body.appendChild(document.createElement('div'))

    // sendFormGone attempt-sticky vetoes before 6s and on remounted formaction, but clears for a normal retry at 6s..10s.
    for (const [waitBeforeRetryMs, useFormAction, expected] of [
      [2900, false, ['alice@example.com', 'retry-after-6s']],
      [0, false, []],
      [2900, true, []]
    ] as const) {
      reset()
      const mount = () =>
        useFormAction
          ? renderActionForms(app, [{ action: '/first', formAction: '/alt' }])[0]
          : renderLogin(app, 'named')
      let form = mount()
      typeInto(fieldOf(form, 'email'), 'alice@example.com')
      typeInto(fieldOf(form, 'password'), 'wrong-1')
      if (useFormAction) {
        submitWith(form, form.querySelector<HTMLButtonElement>('button')!)
      } else {
        submitForm(form)
      }
      typeInto(fieldOf(form, 'password'), '')
      await tick(400)
      app.innerHTML = '<main>Loading…</main>'
      await tick(3200 + waitBeforeRetryMs)
      form = mount()
      typeInto(fieldOf(form, 'email'), 'alice@example.com')
      typeInto(fieldOf(form, 'password'), 'retry-after-6s')
      await tick(400)
      await depart({ url: `${ORIGIN}${useFormAction ? '/alt' : '/dashboard'}` })
      expect(expected.length ? offeredCreds() : offers).toEqual(expected)
    }

    // Remounted form password clear sets attempt-sticky; a valid retry after 6s (before 10s) still offers.
    reset()
    let form = renderLogin(app, 'named')
    fillAndSubmit(form, 'alice@example.com', 'wrong-remount')
    await tick(500)
    form = renderLogin(app, 'named')
    const password = fieldOf(form, 'password')
    typeInto(password, 'partial')
    await tick(400)
    typeInto(password, '')
    await tick(5600)
    typeInto(fieldOf(form, 'email'), 'alice@example.com')
    typeInto(password, 'remount-retry-after-6s')
    await tick(400)
    await depart({ url: `${ORIGIN}/dashboard` })
    expect(offeredCreds()).toEqual(['alice@example.com', 'remount-retry-after-6s'])

    // External sticky invalidations (oversize submit/edit or competing-form clear) are NOT cleared at 6s.
    for (const kind of [
      'oversize-submit-b',
      'oversize-edit-b',
      'clear-b',
      'oversize-after-retry'
    ] as const) {
      reset()
      const [formA, formB] = renderActionForms(app, ['/first', '/second'])
      fillAndSubmit(formA, 'alice@example.com', 'wrong-ext')
      if (kind === 'oversize-after-retry') {
        await tick(6200)
        typeInto(fieldOf(formA, 'password'), 'valid-retry')
        await tick(400)
        typeInto(fieldOf(formA, 'password'), 'x'.repeat(2000))
      } else {
        await tick(kind === 'oversize-submit-b' ? 5500 : 6200)
        if (kind === 'oversize-submit-b') {
          fillAndSubmit(formB, 'bob@example.com', 'x'.repeat(2000))
        } else if (kind === 'oversize-edit-b') {
          typeInto(fieldOf(formB, 'password'), 'x'.repeat(2000))
        } else {
          typeInto(fieldOf(formB, 'password'), 'temp')
          await tick(400)
          typeInto(fieldOf(formB, 'password'), '')
        }
        await tick(kind === 'oversize-submit-b' ? 700 : 400)
        typeInto(fieldOf(formA, 'password'), 'retry-a')
      }
      await tick(400)
      await depart({ url: `${ORIGIN}/dashboard` })
      expect(offers).toEqual([])
    }
  })
})
