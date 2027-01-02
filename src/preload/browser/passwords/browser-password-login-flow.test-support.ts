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
  type BrowserPasswordFormSummary,
  type BrowserPasswordGuestCapture,
  type BrowserPasswordGuestSubmitted
} from '#shared/browser/passwords/browser-passwords-types'
import { installBrowserPasswordDetector } from './browser-password-detector'

type FlowTracker = {
  typed: (origin: string, capture: BrowserPasswordGuestCapture) => void
  navigationInput: (
    origin: string,
    username: string | null,
    action: string | null,
    formSignature?: string | null
  ) => void
  submitted: (origin: string, capture: BrowserPasswordGuestSubmitted, loading?: boolean) => void
  formGone: (formSignature: string) => void
  formReturned: (formSignature: string) => void
  pageForms: (forms: BrowserPasswordFormSummary[]) => void
  navigationStarted: (rendererInitiated: boolean, url?: string) => void
  navigated: (httpStatus: number) => void
  documentReady: () => void
}

export const ORIGIN = 'https://app.example.com'

export function isElementHidden(el: Element): boolean {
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

export const dispatchTrusted = (target: EventTarget, event: Event): void => {
  Object.defineProperty(event, 'isTrusted', { value: true })
  target.dispatchEvent(event)
}

export const typeInto = (input: HTMLInputElement, value: string): void => {
  input.value = value
  dispatchTrusted(input, new Event('input', { bubbles: true, composed: true }))
}

export const submitForm = (form: HTMLFormElement): void =>
  dispatchTrusted(form, new Event('submit', { bubbles: true, cancelable: true }))

export const fillAndSubmit = (
  form: HTMLFormElement,
  email: string | null,
  password: string
): void => {
  if (email !== null) {
    typeInto(form.querySelector('input[type="email"]')!, email)
  }
  for (const pw of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) {
    typeInto(pw, password)
  }
  submitForm(form)
}

export const fieldOf = (form: HTMLFormElement, type: 'email' | 'password'): HTMLInputElement =>
  form.querySelector<HTMLInputElement>(`input[type="${type}"]`)!

export const renderActionForms = (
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

export const renderTwoButtonForm = (
  container: HTMLElement,
  firstFormAction?: string
): [HTMLFormElement, HTMLButtonElement, HTMLButtonElement] => {
  container.innerHTML = `<form action="${ORIGIN}/login"><input type="email" name="email" autocomplete="username"><input type="password" name="password" autocomplete="current-password"><button id="b1" type="submit"${firstFormAction ? ` formaction="${ORIGIN}${firstFormAction}"` : ''}>Primary</button><button id="b2" type="submit" formaction="${ORIGIN}/btn2">Secondary</button></form>`
  const form = container.querySelector('form')!
  return [
    form,
    form.querySelector<HTMLButtonElement>('#b1')!,
    form.querySelector<HTMLButtonElement>('#b2')!
  ]
}

export const submitWith = (form: HTMLFormElement, submitter: HTMLElement): void => {
  const event = new Event('submit', { bubbles: true, cancelable: true })
  Object.defineProperties(event, { isTrusted: { value: true }, submitter: { value: submitter } })
  form.dispatchEvent(event)
}

export const fillAndSubmitWith = (
  form: HTMLFormElement,
  email: string,
  password: string,
  submitter: HTMLElement
): void => {
  typeInto(fieldOf(form, 'email'), email)
  typeInto(fieldOf(form, 'password'), password)
  submitWith(form, submitter)
}

export const renderLogin = (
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

export const crossDocNavigate = (
  t: FlowTracker,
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

export const departAndNavigate = (
  t: FlowTracker,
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

export function installFlowDetector(
  getTracker: () => FlowTracker | null,
  isLoadingMainFrame: () => boolean
): void {
  const navigation = Object.assign(new EventTarget(), {
    currentEntry: { id: 'entry-1' }
  })
  Object.defineProperty(window, 'navigation', { value: navigation, configurable: true })
  const listeners = new Map<string, ((payload: unknown) => void)[]>()
  const ch = BROWSER_PASSWORDS_GUEST_CHANNELS
  const forward =
    <T>(read: (p: unknown) => T | null, apply: (t: FlowTracker, v: T) => void) =>
    (tracker: FlowTracker, payload: unknown): void => {
      const value = read(payload)
      if (value) {
        apply(tracker, value)
      }
    }
  const readSig = (p: unknown): string | null => readBrowserPasswordToken(p, 'formSignature')
  const handlers: Record<string, (t: FlowTracker, p: unknown) => void> = {
    [ch.typed]: forward(readBrowserPasswordCapture, (t, c) => t.typed(ORIGIN, c)),
    [ch.navigationInput]: forward(readBrowserPasswordNavigationInput, (t, n) =>
      t.navigationInput(ORIGIN, n.username, n.action, n.formSignature)
    ),
    [ch.submitted]: forward(readBrowserPasswordSubmitted, (t, s) =>
      t.submitted(ORIGIN, s, isLoadingMainFrame())
    ),
    [ch.formGone]: forward(readSig, (t, sig) => t.formGone(sig)),
    [ch.formReturned]: forward(readSig, (t, sig) => t.formReturned(sig)),
    [ch.pageForms]: forward(readBrowserPasswordFormSummaries, (t, f) => t.pageForms(f))
  }
  installBrowserPasswordDetector({
    send: (channel, payload) => {
      const tracker = getTracker()
      if (tracker) {
        handlers[channel]?.(tracker, payload)
      }
    },
    on: (channel, listener) =>
      void listeners.set(channel, [...(listeners.get(channel) ?? []), listener])
  })
  for (const listener of listeners.get(BROWSER_PASSWORDS_TO_GUEST_CHANNELS.enable) ?? []) {
    listener({ reportPageForms: false })
  }
}
