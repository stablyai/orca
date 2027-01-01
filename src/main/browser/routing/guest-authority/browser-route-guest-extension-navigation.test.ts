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

it('acknowledges a hosted page open before the caller can answer its HTTP request', async () => {
  const state = makeRouteGuestState({ currentUrl: 'data:text/html,' })
  const response = Promise.withResolvers<void>()
  state.guest.loadURL.mockReturnValue(response.promise)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The guest has only the registration, grant and load operation used for direct navigation.
  const guest = state as unknown as NonNullable<Parameters<typeof navigateBrowserRouteGuest>[2]>
  const open = () =>
    navigateBrowserRouteGuest(
      state.registration!,
      'https://example.org/',
      guest,
      undefined,
      'start'
    )
  try {
    await expect(open()).resolves.toBe(true)
    state.navigationGranted = false
    await expect(open()).resolves.toBe(false)
  } finally {
    response.resolve()
  }
})
