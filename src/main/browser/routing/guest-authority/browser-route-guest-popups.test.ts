import { EventEmitter } from 'node:events'
import type { Session, WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../guest-lifecycle/manager/navigation/browser-guest-frame-user-agent-demand', () => ({
  trackBrowserPopupUserAgentDemand: vi.fn()
}))

import {
  createBrowserRouteGuestPopupController,
  type BrowserRouteGuestPopupStateEvent
} from './browser-route-guest-popups'
import {
  isBrowserRouteGuestPopup,
  resetBrowserRouteGuestPopupOwnership
} from './browser-route-guest-popup-ownership'
import {
  createCommand,
  createHarness,
  partition
} from '../../client-pages/execution/browser-client-page-command-executor-test-harness'
import { BrowserClientPageAutomationRuntime } from '../../client-pages/execution/browser-client-page-automation-runtime'
import {
  BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH,
  BROWSER_CLIENT_POPUP_URL_MAX_LENGTH,
  type BrowserClientPopupStateParams
} from '../../../../shared/browser/client-hosting/browser-client-popup-protocol'
import { publishBrowserClientRetainedPage } from '../../client-pages/lifecycle/browser-client-page-availability'
import { settleFreedPageCommand } from '../../client-pages/lifecycle/browser-client-page-freed-operations'
import type { FreedPage } from '../../client-pages/lifecycle/browser-client-page-freed-record'
import type { BrowserClientRetainedPage } from '../../client-pages/lifecycle/browser-client-page-retained-state'

function createFakeWebContents(id: number, session: Session, initialUrl = 'about:blank') {
  const emitter = new EventEmitter()
  let url = initialUrl
  let title = ''
  let loading = false
  let destroyed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements only the WebContents members read by the popup controller.
  const contents = Object.assign(emitter, {
    id,
    session,
    getType: () => 'window',
    getURL: () => url,
    getTitle: () => title,
    isLoadingMainFrame: () => loading,
    isDestroyed: () => destroyed,
    setWebRTCIPHandlingPolicy: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    close: vi.fn(() => {
      if (!destroyed) {
        destroyed = true
        emitter.emit('destroyed')
      }
    }),
    mainFrame: { framesInSubtree: [] }
  }) as unknown as WebContents
  return {
    contents,
    emitter,
    setUrl: (next: string) => {
      url = next
    },
    setTitle: (next: string) => {
      title = next
    },
    setLoading: (next: boolean) => {
      loading = next
    }
  }
}

describe('browser route guest popups lifecycle and executor dispatch', () => {
  afterEach(() => {
    resetBrowserRouteGuestPopupOwnership()
  })

  it('tracks same-origin iframe POST-form window.open + form.submit() popup lifecycle and emits opened event', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session identity is compared by reference only.
    const session = {} as Session
    const opener = createFakeWebContents(41, session, 'http://127.0.0.1:8000/')
    const child = createFakeWebContents(88, session, 'about:blank')
    const events: BrowserRouteGuestPopupStateEvent[] = []
    const openedReports: { openerWebContentsId: number; url: string }[] = []
    const closedListeners: (() => void)[] = []

    const controller = createBrowserRouteGuestPopupController({
      opener: opener.contents,
      partition,
      isNavigationAllowed: () => true,
      dependencies: {
        getPartitionForSession: (s) => (s === session ? partition : null),
        reportOpenedPopup: (opened) => openedReports.push(opened),
        onPopupState: (event) => events.push(event),
        openPopupWindow: (_options, _targetUrl, prepareContent) => {
          expect(prepareContent(child.contents)).toBe(true)
          return {
            contentWebContents: child.contents,
            close: () => {
              for (const listener of closedListeners.splice(0)) {
                listener()
              }
              child.contents.close()
            },
            onClosed: (listener) => closedListeners.push(listener)
          }
        }
      }
    })

    // Simulate click inside same-origin iframe triggering window.open('', 'popupWindow', features) + form.submit().
    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    const response = controller.windowOpenHandler({
      url: 'about:blank',
      frameName: 'popupWindow',
      disposition: 'new-window',
      features: 'width=750,height=500,scrollbars=1,resizable=1'
    })
    expect(response.action).toBe('allow')
    if (response.action !== 'allow' || !response.createWindow) {
      throw new Error('expected createWindow callback')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createWindow only inspects options.webContents and its opener reference.
    const childWindowOptions = {
      webContents: Object.assign(child.contents, { opener: {} })
    } as unknown as Electron.BrowserWindowConstructorOptions
    response.createWindow(childWindowOptions)

    expect(isBrowserRouteGuestPopup(88)).toBe(true)
    expect(openedReports).toEqual([{ openerWebContentsId: 41, url: 'about:blank' }])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      openerWebContentsId: 41,
      browserPageId: 'popup-88',
      url: 'about:blank',
      title: '',
      loading: false,
      revision: 1,
      state: 'open'
    })

    // Simulate form.submit() POST navigating the popup to popup.html.
    child.setLoading(true)
    child.emitter.emit('did-start-loading')
    child.setUrl('http://127.0.0.1:8000/popup.html')
    child.emitter.emit('did-navigate', {}, 'http://127.0.0.1:8000/popup.html')
    child.setTitle('popup')
    child.emitter.emit('page-title-updated', {}, 'popup')
    child.setLoading(false)
    child.emitter.emit('did-stop-loading')

    expect(events.at(-1)).toMatchObject({
      browserPageId: 'popup-88',
      url: 'http://127.0.0.1:8000/popup.html',
      title: 'popup',
      loading: false,
      state: 'open'
    })
    expect(events.at(-1)!.revision).toBeGreaterThan(1)
    expect(controller.hasPopup('popup-88')).toBe(true)
    expect(controller.listPopups()).toEqual([
      expect.objectContaining({
        browserPageId: 'popup-88',
        url: 'http://127.0.0.1:8000/popup.html',
        title: 'popup',
        loading: false
      })
    ])

    // Closing popup via controller emits closed state and releases ownership.
    await expect(controller.closePopup('popup-88')).resolves.toBe(true)
    expect(controller.hasPopup('popup-88')).toBe(false)
    expect(controller.listPopups()).toEqual([])
    expect(isBrowserRouteGuestPopup(88)).toBe(false)
    expect(events.at(-1)).toMatchObject({
      browserPageId: 'popup-88',
      state: 'closed',
      loading: false
    })
    expect(events.at(-1)!.revision).toBeGreaterThan(events.at(-2)!.revision)

    controller.dispose()
  })

  it('dispatches opener-authorized popup automation and closePopup through BrowserClientPageCommandExecutor without retiring opener', async () => {
    const harness = createHarness()
    const livePopups = new Set(['popup-88'])
    const closedPopups: string[] = []
    Object.assign(harness.dependencies.routeWebContents, {
      hasPopup: vi.fn((_claim, popupPageId: string) => livePopups.has(popupPageId)),
      closePopup: vi.fn(async (_claim, popupPageId: string) => {
        if (!livePopups.delete(popupPageId)) {
          return false
        }
        closedPopups.push(popupPageId)
        return true
      }),
      listPopups: vi.fn(() =>
        [...livePopups].map((browserPageId) => ({
          browserPageId,
          webContentsId: 88,
          url: 'http://127.0.0.1:8000/popup.html',
          title: 'popup',
          loading: false,
          revision: 3
        }))
      )
    })

    try {
      const created = await harness.executor.handle(
        createCommand('createPage'),
        new AbortController().signal
      )
      expect(created).toEqual({ status: 'completed' })
      expect(harness.executor.snapshotPopupInventory()).toEqual([
        {
          browserPageId: 'popup-88',
          openerBrowserPageId: 'page-a',
          openerPageHostGeneration: 7,
          revision: 3,
          url: 'http://127.0.0.1:8000/popup.html',
          title: 'popup',
          loading: false
        }
      ])

      // Popup automation executes with popupPageId while authorized by opener page-a.
      const snap = await harness.executor.handle(
        createCommand('navigate', {
          commandSequence: 2,
          commandId: 'snap-popup',
          command: {
            type: 'automation',
            method: 'browser.snapshot',
            params: {},
            popupPageId: 'popup-88',
            agent: true
          }
        }),
        new AbortController().signal
      )
      expect(snap).toEqual({ status: 'completed', value: { clicked: true } })
      expect(harness.dependencies.executeAutomation).toHaveBeenCalledWith(
        expect.objectContaining({
          browserPageId: 'page-a',
          popupPageId: 'popup-88',
          method: 'browser.snapshot'
        }),
        expect.any(AbortSignal)
      )

      // Unknown popup id fails cleanly with browser_tab_not_found.
      const missing = await harness.executor.handle(
        createCommand('navigate', {
          commandSequence: 3,
          commandId: 'snap-missing',
          command: {
            type: 'automation',
            method: 'browser.snapshot',
            params: {},
            popupPageId: 'popup-999',
            agent: true
          }
        }),
        new AbortController().signal
      )
      expect(missing).toMatchObject({ status: 'failed', errorCode: 'browser_tab_not_found' })

      // closePopup closes only popup-88 and leaves opener page-a active.
      const closed = await harness.executor.handle(
        createCommand('navigate', {
          commandSequence: 4,
          commandId: 'close-popup',
          command: {
            type: 'closePopup',
            popupPageId: 'popup-88'
          }
        }),
        new AbortController().signal
      )
      expect(closed).toEqual({ status: 'completed', value: { closed: true } })
      expect(closedPopups).toEqual(['popup-88'])
      expect(harness.executor.hasPage('page-a', 7)).toBe(true)
      expect(harness.executor.snapshotPopupInventory()).toEqual([])
    } finally {
      await harness.executor.close()
    }
  })

  it('forwards popupPageId to executeRpc in BrowserClientPageAutomationRuntime while registering opener', async () => {
    const executeRpc = vi.fn(async () => ({ snapshot: 'Popup loaded by POST.' }))
    const registerGuest = vi.fn(() => true)
    const runtime = new BrowserClientPageAutomationRuntime({
      browserManager: {
        getGuestWebContentsId: vi.fn(() => null),
        registerGuest,
        unregisterGuest: vi.fn()
      },
      getAgentBrowserBridge: () => null,
      executeRpc
    })

    const result = await runtime.execute(
      {
        browserPageId: 'page-a',
        popupPageId: 'popup-88',
        pageHostGeneration: 7,
        browserProfileId: 'default',
        method: 'browser.snapshot',
        params: { page: 'popup-88' },
        agent: true,
        registration: {
          partition,
          browserPageId: 'page-a',
          pageHostGeneration: 7,
          rendererWebContentsId: 11,
          webContentsId: 41
        }
      },
      new AbortController().signal
    )

    expect(result).toEqual({ snapshot: 'Popup loaded by POST.' })
    expect(registerGuest).toHaveBeenCalledWith(
      expect.objectContaining({ browserPageId: 'page-a', webContentsId: 41 })
    )
    expect(executeRpc).toHaveBeenCalledWith(
      'browser.snapshot',
      { page: 'popup-88' },
      true,
      expect.any(AbortSignal),
      expect.any(Function)
    )
  })

  it('tracks nested popups, bumps revision on live list() drift, and avoids subframe loading flicker', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session identity is compared by reference only.
    const session = {} as Session
    const opener = createFakeWebContents(41, session, 'http://127.0.0.1:8000/')
    const child1 = createFakeWebContents(88, session, 'about:blank')
    const child2 = createFakeWebContents(89, session, 'about:blank')
    const createdChildren = [child1, child2]
    let child1Handler:
      | ((details: {
          url: string
          frameName: string
          disposition: string
          features: string
        }) => Electron.WindowOpenHandlerResponse)
      | undefined
    child1.contents.setWindowOpenHandler = vi.fn((handler) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test invokes the installed windowOpenHandler directly.
      child1Handler = handler as typeof child1Handler
    })
    const events: BrowserRouteGuestPopupStateEvent[] = []
    const controller = createBrowserRouteGuestPopupController({
      opener: opener.contents,
      partition,
      isNavigationAllowed: () => true,
      dependencies: {
        getPartitionForSession: (s) => (s === session ? partition : null),
        onPopupState: (event) => events.push(event),
        openPopupWindow: (_options, _targetUrl, prepareContent) => {
          const target = createdChildren.shift()!
          expect(prepareContent(target.contents)).toBe(true)
          return {
            contentWebContents: target.contents,
            close: () => target.contents.close(),
            onClosed: () => {}
          }
        }
      }
    })

    // Open popup-88 from opener.
    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    const res1 = controller.windowOpenHandler({
      url: 'about:blank',
      frameName: 'p1',
      disposition: 'new-window',
      features: 'width=600,height=400'
    })
    if (res1.action !== 'allow' || !res1.createWindow) {
      throw new Error('expected createWindow for popup 1')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createWindow only inspects options.webContents.opener.
    res1.createWindow({
      webContents: Object.assign(child1.contents, { opener: {} })
    } as unknown as Electron.BrowserWindowConstructorOptions)

    // Subframe did-start-loading with isLoadingMainFrame() === false must not flicker loading: true.
    const countBeforeSubframe = events.length
    child1.setLoading(false)
    child1.emitter.emit('did-start-loading')
    expect(events).toHaveLength(countBeforeSubframe)

    // Mutate live fields without emitting an event and verify list() bumps revision.
    child1.setUrl('http://127.0.0.1:8000/popup-1.html')
    child1.setTitle('Popup 1')
    const listed1 = controller.listPopups()
    expect(listed1).toEqual([
      expect.objectContaining({
        browserPageId: 'popup-88',
        url: 'http://127.0.0.1:8000/popup-1.html',
        title: 'Popup 1',
        revision: 2
      })
    ])

    // Open nested popup-89 from popup-88.
    child1.emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    child1.emitter.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    const res2 = child1Handler?.({
      url: 'about:blank',
      frameName: 'p2',
      disposition: 'new-window',
      features: 'width=500,height=300'
    })
    if (!res2 || res2.action !== 'allow' || !res2.createWindow) {
      throw new Error('expected createWindow for nested popup 2')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createWindow only inspects options.webContents.opener.
    res2.createWindow({
      webContents: Object.assign(child2.contents, { opener: {} })
    } as unknown as Electron.BrowserWindowConstructorOptions)

    expect(controller.hasPopup('popup-88')).toBe(true)
    expect(controller.hasPopup('popup-89')).toBe(true)
    expect(controller.listPopups().map((p) => p.browserPageId)).toEqual(['popup-88', 'popup-89'])

    // Disposing opener controller closes both popups and releases ownership.
    controller.dispose()
    expect(controller.listPopups()).toEqual([])
    expect(isBrowserRouteGuestPopup(88)).toBe(false)
    expect(isBrowserRouteGuestPopup(89)).toBe(false)
  })

  it('redacts and clamps popup metadata on desktop before onPopupState wire emission', () => {
    const emitted: BrowserClientPopupStateParams[] = []
    let listener:
      | ((event: {
          registration: BrowserClientRetainedPage['registration']
          openerWebContentsId: number
          browserPageId: string
          webContentsId: number
          url: string
          title: string
          loading: boolean
          revision: number
          state: 'open' | 'closed'
        }) => void)
      | undefined
    const harness = createHarness()
    const registration = {
      partition,
      browserPageId: 'page-a',
      pageHostGeneration: 7,
      rendererWebContentsId: 11,
      webContentsId: 41
    }
    Object.assign(harness.dependencies, {
      onPopupState: (params: BrowserClientPopupStateParams) => emitted.push(params),
      routeWebContents: {
        ...harness.dependencies.routeWebContents,
        watchPopupState: (_id: string, cb: typeof listener) => {
          listener = cb
          return () => {}
        }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the inspected retained page fields are needed by publishBrowserClientRetainedPage.
    const page = {
      generation: 7,
      registration,
      inventory: {
        browserHostClientId: 'desktop-1',
        browserHostGeneration: 3,
        browserPageId: 'page-a',
        pageHostGeneration: 7,
        state: 'active'
      },
      retiring: null,
      reconciling: false
    } as unknown as BrowserClientRetainedPage
    const pages = new Map<string, BrowserClientRetainedPage>()
    publishBrowserClientRetainedPage(harness.dependencies, pages, page)

    listener?.({
      registration,
      openerWebContentsId: 41,
      browserPageId: 'popup-88',
      webContentsId: 88,
      url: `https://kagi.com/search?token=secret&pad=${'x'.repeat(9_000)}`,
      title: 'Z'.repeat(5_000),
      loading: false,
      revision: 1,
      state: 'open'
    })
    listener?.({
      registration,
      openerWebContentsId: 41,
      browserPageId: 'popup-89',
      webContentsId: 89,
      url: 'chrome-extension://abcdefghijklmnop/popup.html',
      title: 'Extension Secret',
      loading: false,
      revision: 1,
      state: 'open'
    })

    expect(emitted).toHaveLength(2)
    expect(emitted[0].url).not.toContain('token=secret')
    expect(emitted[0].url.length).toBe(BROWSER_CLIENT_POPUP_URL_MAX_LENGTH)
    expect(emitted[0].title.length).toBe(BROWSER_CLIENT_POPUP_TITLE_MAX_LENGTH)
    expect(emitted[1]).toMatchObject({ url: 'about:blank', title: '' })
    void harness.executor.close()
  })

  it('refuses closePopup and popup automation on a Memory Saver freed opener without waking it', async () => {
    const remakeForCommand = vi.fn()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settleFreedPageCommand throws before reading freed fields for popup commands.
    const freed = { retiring: Promise.resolve() } as unknown as FreedPage
    const baseInput = {
      signal: new AbortController().signal,
      freed,
      freedPages: new Map([['page-a', freed]]),
      hasBindReplacement: false,
      assertAvailable: () => {},
      isWaking: () => false,
      waitWaking: async () => {},
      drop: async () => {},
      remakeForCommand
    }

    await expect(
      settleFreedPageCommand({
        ...baseInput,
        event: createCommand('navigate', {
          command: { type: 'closePopup', popupPageId: 'popup-88' }
        })
      })
    ).rejects.toMatchObject({
      message: 'browser_tab_not_found',
      detail: 'Browser page popup-88 was not found'
    })

    await expect(
      settleFreedPageCommand({
        ...baseInput,
        event: createCommand('navigate', {
          command: {
            type: 'automation',
            method: 'browser.snapshot',
            params: { page: 'popup-88' },
            popupPageId: 'popup-88',
            agent: true
          }
        })
      })
    ).rejects.toMatchObject({
      message: 'browser_tab_not_found',
      detail: 'Browser page popup-88 was not found'
    })

    expect(remakeForCommand).not.toHaveBeenCalled()
  })

  it('retains popup handle when native window.close throws and reports browser_error instead of browser_tab_not_found', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session identity is compared by reference only.
    const session = {} as Session
    const opener = createFakeWebContents(41, session, 'http://127.0.0.1:8000/')
    const child = createFakeWebContents(95, session, 'http://127.0.0.1:8000/popup.html')
    const events: BrowserRouteGuestPopupStateEvent[] = []
    let shouldThrowOnClose = true

    const controller = createBrowserRouteGuestPopupController({
      opener: opener.contents,
      partition,
      isNavigationAllowed: () => true,
      dependencies: {
        getPartitionForSession: (s) => (s === session ? partition : null),
        onPopupState: (event) => events.push(event),
        openPopupWindow: (_options, _targetUrl, prepareContent) => {
          expect(prepareContent(child.contents)).toBe(true)
          return {
            contentWebContents: child.contents,
            close: () => {
              if (shouldThrowOnClose) {
                throw new Error('native_window_close_failed')
              }
              child.contents.close()
            },
            onClosed: () => {}
          }
        }
      }
    })

    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    const response = controller.windowOpenHandler({
      url: 'about:blank',
      frameName: 'popupWindow',
      disposition: 'new-window',
      features: 'width=600,height=400'
    })
    if (response.action !== 'allow' || !response.createWindow) {
      throw new Error('expected createWindow callback')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createWindow only inspects options.webContents and its opener reference.
    response.createWindow({
      webContents: Object.assign(child.contents, { opener: {} })
    } as unknown as Electron.BrowserWindowConstructorOptions)

    // First close throws while window is still alive -> handle is retained, no closed event emitted.
    await expect(controller.closePopup('popup-95')).resolves.toBe(false)
    expect(controller.hasPopup('popup-95')).toBe(true)
    expect(controller.listPopups()).toHaveLength(1)
    expect(events.some((event) => event.state === 'closed')).toBe(false)

    // Executor maps failed close on a still-live popup to browser_error (not browser_tab_not_found).
    const harness = createHarness()
    Object.assign(harness.dependencies.routeWebContents, {
      hasPopup: () => controller.hasPopup('popup-95'),
      closePopup: () => controller.closePopup('popup-95')
    })
    try {
      await harness.executor.handle(createCommand('createPage'), new AbortController().signal)
      const failedClose = await harness.executor.handle(
        createCommand('navigate', {
          commandSequence: 2,
          commandId: 'close-popup-fail',
          command: { type: 'closePopup', popupPageId: 'popup-95' }
        }),
        new AbortController().signal
      )
      expect(failedClose).toMatchObject({ status: 'failed', errorCode: 'browser_error' })
      expect(controller.hasPopup('popup-95')).toBe(true)

      // Retry succeeds once native close no longer throws -> handle removed and closed event emitted.
      shouldThrowOnClose = false
      const succeededClose = await harness.executor.handle(
        createCommand('navigate', {
          commandSequence: 3,
          commandId: 'close-popup-retry',
          command: { type: 'closePopup', popupPageId: 'popup-95' }
        }),
        new AbortController().signal
      )
      expect(succeededClose).toEqual({ status: 'completed', value: { closed: true } })
      expect(controller.hasPopup('popup-95')).toBe(false)
      expect(events.at(-1)).toMatchObject({ browserPageId: 'popup-95', state: 'closed' })
    } finally {
      await harness.executor.close()
      controller.dispose()
    }
  })

  it('awaits native closed confirmation, coalesces concurrent closes, and keeps popup tracked when close is cancelled', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session identity is compared by reference only.
    const session = {} as Session
    const opener = createFakeWebContents(41, session, 'http://127.0.0.1:8000/')
    const child = createFakeWebContents(96, session, 'http://127.0.0.1:8000/popup.html')
    const events: BrowserRouteGuestPopupStateEvent[] = []
    const closedListeners: (() => void)[] = []
    let closeCalls = 0

    const controller = createBrowserRouteGuestPopupController({
      opener: opener.contents,
      partition,
      isNavigationAllowed: () => true,
      dependencies: {
        closePopupTimeoutMs: 25,
        getPartitionForSession: (s) => (s === session ? partition : null),
        onPopupState: (event) => events.push(event),
        openPopupWindow: (_options, _targetUrl, prepareContent) => {
          expect(prepareContent(child.contents)).toBe(true)
          return {
            contentWebContents: child.contents,
            close: () => {
              // Simulate beforeunload or async close: does not immediately destroy the window.
              closeCalls += 1
            },
            onClosed: (listener) => closedListeners.push(listener)
          }
        }
      }
    })

    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseDown', button: 'left' })
    opener.emitter.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    const response = controller.windowOpenHandler({
      url: 'about:blank',
      frameName: 'popupWindow',
      disposition: 'new-window',
      features: 'width=600,height=400'
    })
    if (response.action !== 'allow' || !response.createWindow) {
      throw new Error('expected createWindow callback')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createWindow only inspects options.webContents and its opener reference.
    response.createWindow({
      webContents: Object.assign(child.contents, { opener: {} })
    } as unknown as Electron.BrowserWindowConstructorOptions)

    // Cancelled close (no closed/destroyed event before timeout) returns false and keeps popup tracked.
    const firstAttempt = controller.closePopup('popup-96')
    const coalescedAttempt = controller.closePopup('popup-96')
    expect(closeCalls).toBe(1)
    await expect(Promise.all([firstAttempt, coalescedAttempt])).resolves.toEqual([false, false])
    expect(controller.hasPopup('popup-96')).toBe(true)
    expect(events.some((event) => event.state === 'closed')).toBe(false)

    // Retry succeeds when native closed fires asynchronously before timeout.
    const retryClose = controller.closePopup('popup-96')
    expect(closeCalls).toBe(2)
    queueMicrotask(() => {
      for (const listener of closedListeners.splice(0)) {
        listener()
      }
      child.contents.close()
    })
    await expect(retryClose).resolves.toBe(true)
    expect(controller.hasPopup('popup-96')).toBe(false)
    expect(events.at(-1)).toMatchObject({ browserPageId: 'popup-96', state: 'closed' })

    controller.dispose()
  })
})
