import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentPageLifecycle } from '../../agent-browser/session-lifecycle/agent-page-lifecycle'
import { browserPageEmulation } from '../../cdp/commands/browser-page-emulation'
import { BrowserClientPageAutomationRuntime } from './browser-client-page-automation-runtime'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('BrowserClientPageAutomationRuntime.retire', () => {
  it('preserves page emulation overrides during profile-switch retirement while clearing them on real page close', async () => {
    const guestIdByPageId = new Map<string, number>([['page-1', 101]])
    const destroySession = vi.fn(async () => {})
    const forgetInterceptPage = vi.fn()
    const tabsChanged = vi.fn()
    const unregisterGuest = vi.fn((browserPageId: string) => {
      guestIdByPageId.delete(browserPageId)
    })
    const onPageClosedSpy = vi
      .spyOn(browserPageEmulation, 'onPageClosed')
      .mockImplementation(() => {})

    const lifecycle = new AgentPageLifecycle({
      browserManager: {
        control: {
          handOverAgentActivity: vi.fn()
        },
        getGuestWebContentsId: (pageId) => guestIdByPageId.get(pageId) ?? null,
        getWorktreeIdForTab: () => 'wt-1'
      },
      pages: {
        findPopupPage: () => undefined,
        getWebContents: () => null,
        resolveTabIdSafe: (webContentsId) => {
          for (const [pageId, guestId] of guestIdByPageId) {
            if (guestId === webContentsId) {
              return pageId
            }
          }
          return null
        }
      },
      routing: {
        retarget: vi.fn(() => false),
        route: vi.fn(),
        routedPage: () => null
      },
      targets: {
        selectFallbackRoutedPage: () => null
      },
      sessions: {
        destroy: destroySession,
        get: () => undefined
      },
      interceptRoutes: {
        forgetPage: forgetInterceptPage,
        hasRoutes: () => false
      },
      tabsChanged
    })

    const bridge = {
      onTabClosed: (guestId: number) => lifecycle.onTabClosed(guestId),
      onProcessSwap: (
        browserPageId: string,
        newWebContentsId: number,
        previousWebContentsId?: number
      ) => lifecycle.onProcessSwap(browserPageId, newWebContentsId, previousWebContentsId)
    }

    const runtime = new BrowserClientPageAutomationRuntime({
      browserManager: {
        getGuestWebContentsId: (pageId) => guestIdByPageId.get(pageId) ?? null,
        registerGuest: vi.fn(() => true),
        unregisterGuest
      },
      getAgentBrowserBridge: () => bridge,
      executeRpc: vi.fn(async () => ({ ok: true }))
    })

    const initialRegistration = {
      partition: 'persist:profile-a',
      browserPageId: 'page-1',
      pageHostGeneration: 1,
      rendererWebContentsId: 10,
      webContentsId: 101
    }

    await runtime.execute(
      {
        browserPageId: 'page-1',
        pageHostGeneration: 1,
        browserProfileId: 'profile-a',
        method: 'browser.setMedia',
        params: { forcedColors: 'active' },
        agent: true,
        registration: initialRegistration
      },
      new AbortController().signal
    )

    // Profile switch retires automation with keepGuestBinding: true before binding the replacement guest.
    await runtime.retire({
      keepGuestBinding: true,
      browserPageId: 'page-1',
      pageHostGeneration: 1,
      registration: initialRegistration
    })

    expect(destroySession).toHaveBeenCalledWith('orca-tab-page-1')
    expect(onPageClosedSpy).not.toHaveBeenCalled()
    expect(forgetInterceptPage).not.toHaveBeenCalled()
    expect(unregisterGuest).not.toHaveBeenCalled()

    // Bind the replacement guest after profile switch, then perform a real page close.
    guestIdByPageId.set('page-1', 102)
    const replacementRegistration = {
      partition: 'persist:profile-b',
      browserPageId: 'page-1',
      pageHostGeneration: 2,
      rendererWebContentsId: 10,
      webContentsId: 102
    }

    await runtime.execute(
      {
        browserPageId: 'page-1',
        pageHostGeneration: 2,
        browserProfileId: 'profile-b',
        method: 'browser.eval',
        params: { expression: '1' },
        agent: true,
        registration: replacementRegistration
      },
      new AbortController().signal
    )

    await runtime.retire({
      browserPageId: 'page-1',
      pageHostGeneration: 2,
      registration: replacementRegistration
    })

    expect(destroySession).toHaveBeenCalledTimes(2)
    expect(onPageClosedSpy).toHaveBeenCalledTimes(1)
    expect(onPageClosedSpy).toHaveBeenCalledWith('page-1')
    expect(forgetInterceptPage).toHaveBeenCalledWith('orca-tab-page-1')
    expect(unregisterGuest).toHaveBeenCalledWith('page-1')
  })
})
