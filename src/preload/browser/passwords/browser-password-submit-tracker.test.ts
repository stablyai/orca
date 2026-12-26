// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS } from './browser-password-guest-channels'
import { createBrowserPasswordFormScanner } from './browser-password-form-scan'
import { createBrowserPasswordSubmitTracker } from './browser-password-submit-tracker'

function trustedEvent<T extends Event>(event: T): T {
  Object.defineProperty(event, 'isTrusted', { configurable: true, value: true })
  return event
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function setup() {
  // Why a fixed clock: every report must fall inside the same-gesture window however slow the run.
  vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 100, 20)
  )
  document.body.innerHTML =
    '<form id="login"><input name="user" value="ada@example.test"><input type="password" name="pass" value="made-up-pass"></form>'
  const scanner = createBrowserPasswordFormScanner((input) => input.value)
  const sent: { channel: string; source: unknown }[] = []
  const tracker = createBrowserPasswordSubmitTracker({
    port: {
      send: (channel, payload) =>
        sent.push({
          channel,
          source:
            typeof payload === 'object' && payload !== null && 'source' in payload
              ? payload.source
              : null
        }),
      on: () => {}
    },
    scanner,
    captureOf: (form) => ({
      ...scanner.summaryOf(form),
      username: form.parsed.username?.element.value ?? null,
      password: form.parsed.password?.element.value ?? null,
      newPassword: null
    }),
    flushTyped: () => {}
  })
  const form = document.getElementById('login')
  form?.addEventListener('submit', tracker.onSubmit)
  const userSubmit = () => form?.dispatchEvent(trustedEvent(new Event('submit')))
  return {
    sent,
    userSubmit,
    // Orca's click on the sign-in button makes the browser dispatch a trusted `submit` too.
    agentSubmit: () => tracker.reportAgentSubmit(scanner.scan()[0], userSubmit)
  }
}

const submitted = (source: string) => ({
  channel: PRELOAD_BROWSER_PASSWORDS_GUEST_CHANNELS.submitted,
  source
})

describe('createBrowserPasswordSubmitTracker', () => {
  it('reports an agent submit that follows a user submit of the same values', () => {
    const t = setup()
    t.userSubmit()
    t.agentSubmit()

    expect(t.sent).toEqual([submitted('submit'), submitted('agent')])
  })

  it('reports a user submit that follows an agent submit of the same values', () => {
    const t = setup()
    t.agentSubmit()
    t.userSubmit()
    // The user's own submit is still deduplicated against itself.
    t.userSubmit()

    expect(t.sent).toEqual([submitted('agent'), submitted('submit')])
  })

  it('does not report the submit event an agent submit dispatches as a user submit', () => {
    const t = setup()
    t.agentSubmit()

    expect(t.sent).toEqual([submitted('agent')])
  })
})
