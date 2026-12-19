// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installBrowserPasswordDetector } from './browser-password-detector'
import {
  PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS,
  PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS
} from './browser-password-guest-channels'

function trusted<T extends Event>(event: T): T {
  Object.defineProperty(event, 'isTrusted', { value: true })
  return event
}

function loginForm(): HTMLFormElement {
  const form = document.createElement('form')
  form.innerHTML =
    '<input type="email" name="email" autocomplete="username">' +
    '<input type="password" name="password" autocomplete="current-password">' +
    '<button type="submit">Sign in</button>'
  return form
}

/** Starts the detector on a page with one login form; returns the channels it sends. */
function startOnLoginPage(): { sent: string[]; form: HTMLFormElement } {
  vi.useFakeTimers()
  // happy-dom has no layout; give attached elements a box so the scan sees visible fields.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.isConnected ? new DOMRect(0, 0, 100, 20) : new DOMRect()
  })
  const sent: string[] = []
  const listeners = new Map<string, (payload: unknown) => void>()
  installBrowserPasswordDetector({
    send: (channel) => sent.push(channel),
    on: (channel, listener) => listeners.set(channel, listener)
  })
  const form = document.body.appendChild(loginForm())
  listeners.get(PRELOAD_BROWSER_PASSWORDS_TO_GUEST_CHANNELS.enable)?.({ reportPageForms: false })
  return { sent, form }
}

function typeAndSubmit(form: HTMLFormElement, password: string): void {
  const [email, secret] = Array.from(form.querySelectorAll('input'))
  for (const [input, value] of [
    [email, 'me@example.com'],
    [secret, password]
  ] as const) {
    input.value = value
    input.dispatchEvent(trusted(new Event('input', { bubbles: true })))
  }
  form.dispatchEvent(trusted(new Event('submit', { bubbles: true, cancelable: true })))
}

/** A page refusing the password: the form gives way to a spinner, then a new login form. */
async function refuseAfterSpinner(form: HTMLFormElement, spinnerMs: number) {
  const spinner = document.createElement('div')
  form.replaceWith(spinner)
  await vi.advanceTimersByTimeAsync(spinnerMs)
  const again = loginForm()
  spinner.replaceWith(again)
  return again
}

describe('installBrowserPasswordDetector', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('does not report a submitted login form gone when the page shows it again after a spinner', async () => {
    const { sent, form } = startOnLoginPage()
    typeAndSubmit(form, 'wrong-password')
    expect(sent).toContain(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.submitted)
    const again = await refuseAfterSpinner(form, 1000)
    await vi.advanceTimersByTimeAsync(1000)

    // The retry is refused too, after a longer check than the first submit's wait has left.
    typeAndSubmit(again, 'still-wrong')
    await refuseAfterSpinner(again, 1500)
    await vi.advanceTimersByTimeAsync(5000)

    // Main treats formGone as a successful sign-in and offers to save the refused password.
    expect(sent).not.toContain(PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.formGone)
  })
})
