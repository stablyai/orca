import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import {
  isBrowserRouteGuestNavigationAllowed,
  navigateBrowserRouteGuest
} from './browser-route-guest-lifecycle'

const EXT_A = 'eiaeiblijfjekdanodkjadfinkhbfgcd'
const EXT_B = 'fdjamakpfbbddfjaooikfcpapjohcfmg'

function makeRouteGuestState(options: {
  currentUrl: string
  loadedExtensionIds?: string[]
  navigationGranted?: boolean
  registered?: boolean
}) {
  const loaded = new Set(options.loadedExtensionIds ?? [])
  const loadURL = vi.fn().mockResolvedValue(undefined)
  return {
    guest: {
      getURL: () => options.currentUrl,
      loadURL,
      session: {
        extensions: {
          getExtension: (id: string) => (loaded.has(id) ? { id } : null)
        }
      }
    },
    registration:
      options.registered === false
        ? null
        : {
            partition: 'persist:orca-browser-v1-abc123',
            browserPageId: 'page-1',
            pageHostGeneration: 1,
            rendererWebContentsId: 10,
            webContentsId: 20
          },
    navigationGranted: options.navigationGranted ?? true
  }
}

describe('browser route guest chrome-extension:// navigation boundary', () => {
  it('blocks web-to-extension, cross-extension, unloaded-extension, and revoked-authority navigations', () => {
    const webState = makeRouteGuestState({
      currentUrl: 'https://evil.example/login',
      loadedExtensionIds: [EXT_A]
    })
    expect(
      isBrowserRouteGuestNavigationAllowed(
        webState,
        `chrome-extension://${EXT_A}/app.html`,
        () => true
      )
    ).toBe(false)

    const extState = makeRouteGuestState({
      currentUrl: `chrome-extension://${EXT_A}/app.html`,
      loadedExtensionIds: [EXT_A, EXT_B]
    })
    expect(
      isBrowserRouteGuestNavigationAllowed(
        extState,
        `chrome-extension://${EXT_B}/index.html`,
        () => true
      )
    ).toBe(false)

    const unloadedState = makeRouteGuestState({
      currentUrl: `chrome-extension://${EXT_A}/app.html`,
      loadedExtensionIds: []
    })
    expect(
      isBrowserRouteGuestNavigationAllowed(
        unloadedState,
        `chrome-extension://${EXT_A}/login.html`,
        () => true
      )
    ).toBe(false)

    const revokedState = makeRouteGuestState({
      currentUrl: `chrome-extension://${EXT_A}/app.html`,
      loadedExtensionIds: [EXT_A],
      navigationGranted: false
    })
    expect(
      isBrowserRouteGuestNavigationAllowed(
        revokedState,
        `chrome-extension://${EXT_A}/login.html`,
        () => true
      )
    ).toBe(false)
    expect(
      isBrowserRouteGuestNavigationAllowed(
        extState,
        `chrome-extension://${EXT_A}/login.html`,
        () => false
      )
    ).toBe(false)
  })
})

it('releases a hosted open at the guest deadline even when the caller serves the page', async () => {
  const state = makeRouteGuestState({ currentUrl: 'data:text/html,' })
  const response = Promise.withResolvers<void>()
  state.guest.loadURL.mockReturnValue(response.promise)
  const guest = Object.assign(new EventEmitter(), state.guest)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Direct navigation needs only the registration, grant and guest load events.
  const current = { ...state, guest } as unknown as NonNullable<
    Parameters<typeof navigateBrowserRouteGuest>[2]
  >
  vi.useFakeTimers()
  try {
    const opened = navigateBrowserRouteGuest(
      state.registration!,
      'https://example.org/',
      current,
      'open'
    )
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(opened).resolves.toBe(false)
    expect(guest.listenerCount('did-finish-load')).toBe(0)
  } finally {
    response.resolve()
    vi.useRealTimers()
  }
})
