import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserManager } from '../manager/browser-manager'
import { BrowserPendingNavigations } from '../manager/navigation/browser-pending-navigations'
import {
  browserSignInOrigin,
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
    isDestroyed: () => false,
    isWaitingForResponse: () => true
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
  vi.restoreAllMocks()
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
  const APP = 'https://app.example.test'
  const EVIL = 'https://evil.example.test'

  it.each([
    { name: 'the site the tab was sent to', page: '', sentTo: APP, asks: APP, answered: true },
    { name: 'the first load of a tab or popup a page opened', page: '', opened: EVIL, asks: EVIL },
    {
      name: 'a command in a tab a page opened',
      page: '',
      opened: EVIL,
      sentTo: APP,
      asks: APP,
      answered: true
    },
    {
      name: 'a page that changes its address meanwhile',
      page: EVIL,
      sentTo: APP,
      pushState: `${EVIL}/next`,
      asks: APP,
      answered: true
    },
    {
      name: 'a redirect back to the site of the page',
      page: APP,
      sentTo: EVIL,
      redirect: APP,
      asks: APP
    },
    { name: 'the site a page was on', page: APP, chosenByPage: APP, asks: APP, answered: true },
    { name: 'a frame', page: APP, asks: EVIL },
    { name: 'a frame while another page loads', page: APP, sentTo: APP, asks: EVIL },
    { name: 'a redirect to another site', page: '', sentTo: APP, redirect: EVIL, asks: EVIL },
    { name: 'another port', page: '', sentTo: APP, redirect: `${APP}:8443`, asks: `${APP}:8443` },
    {
      name: 'another scheme',
      page: '',
      sentTo: APP,
      redirect: 'http://app.example.test',
      asks: 'http://app.example.test'
    },
    { name: 'a site the page chose', page: APP, chosenByPage: EVIL, asks: EVIL },
    {
      name: 'a site chosen by a frame that is gone',
      page: APP,
      sentTo: EVIL,
      initiatorGone: true,
      asks: EVIL
    },
    { name: 'a page that has arrived', page: APP, sentTo: EVIL, waiting: false, asks: EVIL }
  ])(
    'answers an open prompt only for the navigation of the tab: $name',
    async ({
      page,
      opened,
      sentTo,
      chosenByPage,
      pushState,
      redirect,
      initiatorGone,
      waiting,
      asks,
      answered
    }) => {
      vi.spyOn(browserManager, 'resolvePagePromptTarget').mockReturnValue('awaiting-registration')
      const { guest, emitDestroyed } = createFakeGuest(101, page)
      vi.spyOn(guest, 'isWaitingForResponse').mockReturnValue(waiting ?? true)
      const navigations = new BrowserPendingNavigations({ popupOwner: () => null })
      if (opened) {
        navigations.start(101, opened, false, 'without-initiator')
      }
      if (sentTo) {
        navigations.noteCommanded(guest, sentTo)
        navigations.start(101, sentTo, false, 'without-initiator')
      }
      if (chosenByPage) {
        navigations.start(101, chosenByPage, true, 'with-initiator')
      }
      if (pushState) {
        navigations.start(101, pushState, true, 'same-document')
      }
      if (initiatorGone) {
        navigations.noteChosenByPage(101)
      }
      if (redirect) {
        navigations.redirect(101, redirect, false)
      }
      const preventDefault = vi.fn()
      const callback = vi.fn()
      handleBrowserGuestLogin(
        { preventDefault },
        guest,
        loginDetails(`${asks}/protected`),
        AUTH_INFO,
        callback
      )
      expect(preventDefault).toHaveBeenCalledTimes(1)

      const signInOrigin = browserSignInOrigin(guest, navigations)
      setBrowserGuestHttpAuthCredentials(guest, 'alice', 'secret', signInOrigin)
      await Promise.resolve()

      expect(signInOrigin).toBe(answered ? APP : null)
      expect(callback.mock.calls).toEqual(answered ? [['alice', 'secret']] : [])
      emitDestroyed()
    }
  )
})
