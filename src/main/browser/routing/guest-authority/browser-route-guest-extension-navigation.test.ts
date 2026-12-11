import { describe, expect, it, vi } from 'vitest'
import {
  isBrowserRouteGuestNavigationAllowed,
  navigateBrowserRouteGuest
} from './browser-route-guest-lifecycle'
import type { BrowserRouteGuestState } from './browser-route-webcontents-state'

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
  it('allows same-extension navigation when route authority is live and the extension is loaded', () => {
    const state = makeRouteGuestState({
      currentUrl: `chrome-extension://${EXT_A}/app.html`,
      loadedExtensionIds: [EXT_A]
    })
    expect(
      isBrowserRouteGuestNavigationAllowed(
        state,
        `chrome-extension://${EXT_A}/login.html?step=2`,
        () => true
      )
    ).toBe(true)
  })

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

  it('keeps server-driven navigateBrowserRouteGuest rejecting chrome-extension:// URLs', async () => {
    const state = makeRouteGuestState({
      currentUrl: 'about:blank',
      loadedExtensionIds: [EXT_A]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes a minimal stub that only verifies early URL rejection before guest methods run.
    const routeState = state as unknown as BrowserRouteGuestState
    const navigated = await navigateBrowserRouteGuest(
      state.registration!,
      `chrome-extension://${EXT_A}/app.html`,
      routeState,
      () => true
    )
    expect(navigated).toBe(false)
    expect(state.guest.loadURL).not.toHaveBeenCalled()
  })
})
