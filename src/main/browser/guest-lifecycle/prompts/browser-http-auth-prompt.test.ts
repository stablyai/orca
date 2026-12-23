import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertAgentBrowserPassthroughStaysOnPage } from '../../agent-browser/protocol/agent-browser-passthrough-arguments'
import {
  clearBrowserGuestHttpAuthCredentials,
  setBrowserGuestHttpAuthCredentials
} from './browser-http-auth-credentials'
import { handleBrowserGuestLogin } from './browser-http-auth-prompt'

type FakeGuest = {
  guest: Electron.WebContents
  emitNavigation: (url: string, isInPlace?: boolean, isMainFrame?: boolean) => void
  emitDestroyed: () => void
}

function createFakeGuest(id: number, initialUrl: string): FakeGuest {
  let url = initialUrl
  const emitter = new EventEmitter()
  const partial = Object.assign(emitter, {
    id,
    getURL: () => url,
    isDestroyed: () => false
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the EventEmitter and WebContents methods used by handleBrowserGuestLogin
  const guest = partial as unknown as Electron.WebContents
  return {
    guest,
    emitNavigation: (nextUrl: string, isInPlace = false, isMainFrame = true) => {
      if (isMainFrame) {
        url = nextUrl
      }
      emitter.emit('did-start-navigation', {}, nextUrl, isInPlace, isMainFrame)
    },
    emitDestroyed: () => {
      emitter.emit('destroyed')
    }
  }
}

function loginDetails(
  url: string,
  overrides: Partial<Electron.AuthenticationResponseDetails> = {}
): Electron.AuthenticationResponseDetails {
  return {
    pid: 0,
    url,
    responseHeaders: {},
    firstAuthAttempt: true,
    isRequestForNavigation: true,
    ...overrides
  }
}

const AUTH_INFO: Electron.AuthInfo = {
  isProxy: false,
  scheme: 'basic',
  host: 'app.example.test',
  port: 443,
  realm: 'Restricted'
}

afterEach(() => {
  clearBrowserGuestHttpAuthCredentials(101)
  clearBrowserGuestHttpAuthCredentials(102)
})

describe('origin-scoped browser guest HTTP auth credentials', () => {
  it('answers same-origin login challenges and never sends credentials to another origin', () => {
    const { guest } = createFakeGuest(101, 'https://app.example.test/dashboard')
    const result = setBrowserGuestHttpAuthCredentials(guest, 'alice', 'secret')
    expect(result).toEqual({ ok: true, origin: 'https://app.example.test' })

    const sameOriginPreventDefault = vi.fn()
    const sameOriginCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: sameOriginPreventDefault },
      guest,
      loginDetails('https://app.example.test/api'),
      AUTH_INFO,
      sameOriginCallback
    )
    expect(sameOriginPreventDefault).toHaveBeenCalledTimes(1)
    expect(sameOriginCallback).toHaveBeenCalledWith('alice', 'secret')

    // Cross-origin navigation must not receive the programmed credentials.
    const otherOriginCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: vi.fn() },
      guest,
      loginDetails('https://other.example.test/steal'),
      AUTH_INFO,
      otherOriginCallback
    )
    expect(otherOriginCallback).not.toHaveBeenCalledWith('alice', 'secret')

    // Cross-origin subresource must not receive the programmed credentials.
    const subresourcePreventDefault = vi.fn()
    const subresourceCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: subresourcePreventDefault },
      guest,
      loginDetails('https://other.example.test/img.png', { isRequestForNavigation: false }),
      AUTH_INFO,
      subresourceCallback
    )
    expect(subresourcePreventDefault).not.toHaveBeenCalled()
    expect(subresourceCallback).not.toHaveBeenCalled()
  })

  it('locks blank-tab credentials to the first top-level navigation origin, not a later challenge', () => {
    const fake = createFakeGuest(102, 'about:blank')
    expect(setBrowserGuestHttpAuthCredentials(fake.guest, 'bob', 'pw')).toEqual({
      ok: true,
      origin: null
    })

    // First navigation to a public landing page locks the origin to first.example.test.
    fake.emitNavigation('https://first.example.test/landing')

    // Same-origin subresource challenge on first.example.test succeeds.
    const subresourceCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: vi.fn() },
      fake.guest,
      loginDetails('https://first.example.test/api', { isRequestForNavigation: false }),
      AUTH_INFO,
      subresourceCallback
    )
    expect(subresourceCallback).toHaveBeenCalledWith('bob', 'pw')

    // Retry on the same origin must not loop infinitely.
    const retryCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: vi.fn() },
      fake.guest,
      loginDetails('https://first.example.test/api', { firstAuthAttempt: false }),
      AUTH_INFO,
      retryCallback
    )
    expect(retryCallback).not.toHaveBeenCalledWith('bob', 'pw')

    // Navigating later to an unrelated protected origin must not receive credentials.
    fake.emitNavigation('https://second.example.test/protected')
    const secondOriginCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: vi.fn() },
      fake.guest,
      loginDetails('https://second.example.test/protected'),
      AUTH_INFO,
      secondOriginCallback
    )
    expect(secondOriginCallback).not.toHaveBeenCalledWith('bob', 'pw')

    // Destroyed listener clears stored credentials.
    fake.emitDestroyed()
    const afterDestroyCallback = vi.fn()
    handleBrowserGuestLogin(
      { preventDefault: vi.fn() },
      fake.guest,
      loginDetails('https://first.example.test/landing'),
      AUTH_INFO,
      afterDestroyCallback
    )
    expect(afterDestroyCallback).not.toHaveBeenCalledWith('bob', 'pw')
  })

  it('blocks raw agent-browser passthrough for set credentials', () => {
    expect(() =>
      assertAgentBrowserPassthroughStaysOnPage(['set', 'credentials', 'u', 'p'])
    ).toThrow(/set credentials/)
  })
})
